import { z } from 'zod'
import { commentState, commentPage, SourceComment, type SourceCommentState, type SourceCommentOptions, type SourceCommentPage } from '@antumi/plugin-sdk'
import { MAX_ISSUE_TITLE_LENGTH, MAX_TASK_IMAGES, type SourceIssue, type SourceCommentResult, type SourceStatusResult, type SourceTransitions, type SourceUser } from '@antumi/plugin-sdk'
import { SourceError } from './source-error.js'
import { absoluteUploads, gitlabImages, type GitLabImage } from './gitlab-images.js'
import { downloadGitLabImage } from './gitlab-image-download.js'
import type { GitLabFilter } from './gitlab-settings.js'

export const GITLAB_KEY_PATTERN = /^([A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)+)#([1-9][0-9]*)$/

export type GitLabCredentials = { token: string }
export type GitLabComment = { author: string; created: number | null; body: string }
export type GitLabIssue = SourceIssue & {
  images?: GitLabImage[]
  commentState?: SourceCommentState
  project: string
  author: string
  assigneeNames: string[]
  body: string
  labels: string[]
  comments: GitLabComment[]
  commentTotal: number
}

export type GitLabApi = {
  download?(image: GitLabImage, signal: AbortSignal): Promise<Uint8Array>
  commentImage?(key: string, id: string, signal: AbortSignal): Promise<{ name: string; bytes: Uint8Array }>
  commentChanges?(key: string, signal: AbortSignal, options: SourceCommentOptions): Promise<SourceCommentPage>
  myself(signal: AbortSignal): Promise<{ username: string }>
  list(filter: GitLabFilter, project: string, signal: AbortSignal): Promise<SourceIssue[]>
  issue(key: string, signal: AbortSignal): Promise<GitLabIssue>
  transitions?(key: string, signal: AbortSignal): Promise<SourceTransitions>
  transition?(key: string, id: string, signal: AbortSignal): Promise<SourceStatusResult>
  comment?(key: string, markdown: string, mentions: readonly SourceUser[], signal: AbortSignal): Promise<SourceCommentResult>
}

const TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const MAX_ERROR_BYTES = 64 * 1024
const LIST_LIMIT = 200
const PAGE_SIZE = 100
const COMMENT_LIMIT = 20
// The snapshot reads at most this many pages of notes looking for the latest comments.
const SNAPSHOT_NOTE_PAGES = 10
const REDIRECTS = new Set([301, 302, 303, 307, 308])

// Self-hosted versions differ in what they send, so everything past identity is optional, and id
// is read leniently: it only feeds the ownership facts.
const User = z.object({
  username: z.string(),
  id: z.number().int().positive().optional().catch(undefined),
  name: z.string().nullish().catch(undefined),
  bot: z.boolean().optional().catch(undefined)
})
const IssueRow = z.object({
  iid: z.number().int().positive(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  state: z.string(),
  web_url: z.string(),
  updated_at: z.string().nullish(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string().nullish() })])).nullish().catch(undefined),
  author: User.nullish().catch(undefined),
  assignees: z.array(User).optional().catch(undefined),
  assignee: User.nullish().catch(undefined),
  user_notes_count: z.number().int().nonnegative().nullish().catch(undefined),
  issue_type: z.string().nullish().catch(undefined),
  references: z.object({ full: z.string().nullish() }).nullish().catch(undefined)
})
type IssueRow = z.infer<typeof IssueRow>
const Note = z.object({
  id: z.number().int().positive(),
  body: z.string().nullish(),
  author: User.nullish().catch(undefined),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  // Set on GitLab's own activity entries (label changes, mentions, …), which are not comments.
  system: z.boolean().nullish(),
  noteable_iid: z.number().int().nullish().catch(undefined)
})
type Note = z.infer<typeof Note>
const ErrorBody = z.object({ message: z.unknown().optional(), error: z.string().optional(), error_description: z.string().optional() })

const WRITE_FORBIDDEN = 'GitLab Token 没有写权限，请换一个有写权限的 Token 重新登录：需要 api 权限范围（read_api 只能读）；关闭或重新打开 Issue 还要在项目里至少是 Reporter，或者是 Issue 的作者、处理人。'
const RATE_LIMITED = 'GitLab 请求过于频繁，请稍后重试'

type Move = { id: string; name: string; action: string; category: 'todo' | 'done'; event: 'close' | 'reopen' }
const CLOSE: Move = { id: 'close', name: 'closed', action: 'Close', category: 'done', event: 'close' }
const REOPEN: Move = { id: 'reopen', name: 'opened', action: 'Reopen', category: 'todo', event: 'reopen' }

function moves(row: IssueRow): Move[] {
  if (row.state === 'opened') return [CLOSE]
  return row.state === 'closed' ? [REOPEN] : []
}

const TYPES: Record<string, string> = {
  issue: 'Issue', incident: 'Incident', task: 'Task', test_case: 'Test case', requirement: 'Requirement',
  objective: 'Objective', key_result: 'Key result', ticket: 'Ticket'
}

// GitLab before 13 has no issue_type; everything there is an issue.
function kindOf(row: IssueRow): { id: string; name: string } {
  const id = (row.issue_type || 'issue').toLowerCase()
  return { id, name: TYPES[id] ?? id.replace(/_/g, ' ').replace(/^./, (first) => first.toUpperCase()) }
}

function statusOf(row: IssueRow): SourceStatusResult {
  return { status: row.state, statusCategory: row.state === 'opened' ? 'todo' : row.state === 'closed' ? 'done' : 'unknown' }
}

// By GitLab's numeric id: a username can be changed.
function person(user: z.infer<typeof User>): SourceUser | undefined {
  return user.id === undefined ? undefined : { id: String(user.id), name: user.username }
}

// GitLab's convention for the users behind project and group access tokens.
const TOKEN_BOT = /^(?:project|group)_[0-9]+_bot(?:_[0-9a-f]+)?[0-9]*$/

function assigneesOf(row: IssueRow): z.infer<typeof User>[] | undefined {
  if (row.assignees) return row.assignees
  // Older versions send only the single assignee.
  return row.assignee === undefined ? undefined : row.assignee ? [row.assignee] : []
}

// Who the issue is with, as GitLab has it; what cannot be told is left out, never guessed.
function ownershipFacts(row: IssueRow): Pick<SourceTransitions, 'assignees' | 'reporter'> {
  const author = row.author ? person(row.author) : row.author
  const reporter = author === undefined ? {} : { reporter: author }
  const assigned = assigneesOf(row)?.map(person)
  if (!assigned) return reporter
  const known = assigned.flatMap((user) => (user ? [user] : []))
  if (known.length !== assigned.length) return reporter
  return { ...reporter, assignees: [...new Map(known.map((user) => [user.id, user])).values()] }
}

export function parseKey(key: string): { project: string; iid: string } {
  const match = GITLAB_KEY_PATTERN.exec(key)
  if (!match || key.length > 160 || (match[1] ?? '').split('/').some((part) => part === '.' || part === '..')) {
    throw new SourceError('not-found', `not a GitLab issue key: ${key}`)
  }
  return { project: match[1] ?? '', iid: match[2] ?? '' }
}

const issuePath = ({ project, iid }: { project: string; iid: string }) => `/projects/${encodeURIComponent(project)}/issues/${iid}`

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new SourceError('request-failed', 'unexpected reply from GitLab')
  return parsed.data
}

async function readBytes(response: Response, limit: number): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new SourceError('response-too-large', `GitLab answered with more than ${limit} bytes`)
  }
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw new SourceError('response-too-large', `GitLab answered with more than ${limit} bytes`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

async function readText(response: Response, limit: number): Promise<string> {
  return Buffer.from(await readBytes(response, limit)).toString('utf8')
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return JSON.parse(await readText(response, MAX_RESPONSE_BYTES))
  } catch (error) {
    if (error instanceof SourceError) throw error
    throw new SourceError('request-failed', 'GitLab did not answer with JSON')
  }
}

function time(value: string | null | undefined): number | null {
  const ms = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? ms : null
}

function labels(row: IssueRow): string[] {
  return (row.labels ?? []).flatMap((label) => {
    const name = typeof label === 'string' ? label : label.name
    return name ? [name] : []
  })
}

// references.full is `group/project#iid` (GitLab 12.6+); the web address is the fallback.
function projectOf(row: IssueRow, base: string): string | null {
  const full = row.references?.full
  if (full?.endsWith(`#${row.iid}`)) return full.slice(0, -`#${row.iid}`.length)
  try {
    const url = new URL(row.web_url)
    const root = new URL(`${base}/`)
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return null
    const match = /^(.+?)\/(?:-\/)?(?:issues|work_items)\/([0-9]+)$/.exec(url.pathname.slice(root.pathname.length))
    return match && match[2] === String(row.iid) ? decodeURIComponent(match[1] ?? '') : null
  } catch {
    return null
  }
}

function summarize(project: string, row: IssueRow): SourceIssue | null {
  const key = `${project}#${row.iid}`
  if (!GITLAB_KEY_PATTERN.test(key) || key.length > 160) return null
  const issueLabels = labels(row)
  const priority = issueLabels.find((label) => /^p[0-4]$/i.test(label) || /^priority(?:\s*[:=-]|$)/i.test(label)) ?? null
  return {
    key,
    title: (row.title ?? '').slice(0, MAX_ISSUE_TITLE_LENGTH),
    url: row.web_url,
    ...statusOf(row),
    type: kindOf(row).name,
    typeId: kindOf(row).id,
    scope: { id: project, name: project },
    priority,
    updatedAt: time(row.updated_at)
  }
}

async function failure(response: Response): Promise<SourceError> {
  let detail = ''
  try {
    const body = ErrorBody.parse(JSON.parse(await readText(response, MAX_ERROR_BYTES)))
    // Validation failures come as { message: { field: ["is invalid"] } }.
    const message = typeof body.message === 'string' ? body.message : body.message && typeof body.message === 'object' ? JSON.stringify(body.message) : ''
    detail = body.error_description || message || body.error || ''
  } catch {
    detail = ''
  }
  const message = detail.slice(0, 300) || `GitLab answered ${response.status}`
  switch (response.status) {
    case 400:
      return new SourceError('bad-query', message)
    case 401:
      return new SourceError('auth-failed', message)
    case 403:
      return new SourceError('forbidden', message)
    case 404:
      return new SourceError('not-found', message)
    case 429:
      return new SourceError('request-failed', RATE_LIMITED)
    default:
      return new SourceError('request-failed', message)
  }
}

// A write follows a read of the same issue, so a 404 here means the token may read but not write.
async function writeFailure(response: Response): Promise<SourceError> {
  const error = await failure(response)
  if (response.status === 403 && /locked/i.test(error.message)) return new SourceError('request-failed', 'GitLab 上这个 Issue 的讨论已锁定，无法写入')
  if (response.status === 403 || response.status === 404) return new SourceError('forbidden', WRITE_FORBIDDEN)
  if (response.status === 400 || response.status === 422) return new SourceError('request-failed', `GitLab 拒绝了这次写入：${error.message}`)
  return error
}

export class GitLabClient implements GitLabApi {
  constructor(
    private readonly base: string,
    private readonly credentials: GitLabCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  async myself(signal: AbortSignal): Promise<{ username: string }> {
    return parse(User, await this.get('/user', signal))
  }

  async list(filter: GitLabFilter, project: string, signal: AbortSignal): Promise<SourceIssue[]> {
    if (!project) return this.listPages('/issues', filter, signal)
    const id = encodeURIComponent(project)
    try {
      return await this.listPages(`/projects/${id}/issues`, filter, signal)
    } catch (error) {
      if (!(error instanceof SourceError) || error.code !== 'not-found') throw error
    }
    try {
      return await this.listPages(`/groups/${id}/issues`, filter, signal)
    } catch (error) {
      if (error instanceof SourceError && error.code === 'not-found') throw new SourceError('bad-query', `GitLab 上找不到项目或群组 ${project}，或者 Token 看不到它`)
      throw error
    }
  }

  private async listPages(path: string, filter: GitLabFilter, signal: AbortSignal): Promise<SourceIssue[]> {
    const issues: SourceIssue[] = []
    for (let page = 1; issues.length < LIST_LIMIT; page += 1) {
      const query = new URLSearchParams(filter)
      query.set('order_by', 'updated_at')
      query.set('sort', 'desc')
      query.set('per_page', String(PAGE_SIZE))
      query.set('page', String(page))
      const rows = parse(z.array(IssueRow), await this.get(`${path}?${query}`, signal))
      issues.push(...rows.flatMap((row) => {
        const project = projectOf(row, this.base)
        const summary = project ? summarize(project, row) : null
        return summary ? [summary] : []
      }))
      if (rows.length < PAGE_SIZE) break
    }
    return issues.slice(0, LIST_LIMIT)
  }

  // Reads the issue and checks GitLab answered for the one asked: paths are case-insensitive there.
  private async row(key: string, signal: AbortSignal): Promise<{ row: IssueRow; project: string; path: string }> {
    const parsed = parseKey(key)
    const path = issuePath(parsed)
    const row = parse(IssueRow, await this.get(path, signal))
    const project = projectOf(row, this.base) ?? parsed.project
    if (String(row.iid) !== parsed.iid || project.toLowerCase() !== parsed.project.toLowerCase()) {
      throw new SourceError('request-failed', 'GitLab answered with a mismatched issue')
    }
    return { row, project: parsed.project, path }
  }

  async issue(key: string, signal: AbortSignal): Promise<GitLabIssue> {
    const { row, project, path } = await this.row(key, signal)
    const summary = summarize(project, row)
    if (!summary) throw new SourceError('request-failed', 'GitLab answered with a mismatched issue')
    const { notes, complete } = await this.latestNotes(path, signal)
    const structured = notes.map((note) => SourceComment.safeParse(this.structuredComment(note, project, summary.url)))
    const state = complete && structured.every((value) => value.success) ? commentState(structured.flatMap((value) => value.data ? [value.data] : [])) : undefined
    const recent = notes.slice(-COMMENT_LIMIT)
    const assignees = assigneesOf(row) ?? []
    return {
      ...summary,
      images: [...new Map([
        ...gitlabImages(row.description ?? '', this.base, project),
        ...recent.flatMap((note) => gitlabImages(note.body ?? '', this.base, project))
      ].map((image) => [image.id, image])).values()],
      ...(state ? { commentState: state } : {}),
      project,
      author: row.author?.username ?? '',
      assigneeNames: assignees.map((user) => user.username),
      body: absoluteUploads(row.description ?? '', this.base, project),
      labels: labels(row),
      comments: recent.map((note) => ({ author: note.author?.username ?? '', created: time(note.created_at), body: absoluteUploads(note.body ?? '', this.base, project) })),
      commentTotal: row.user_notes_count ?? recent.length
    }
  }

  // Newest first, so the latest comments and every one sharing the newest time come in the first
  // pages; system notes are skipped. Oldest first in the result.
  private async latestNotes(path: string, signal: AbortSignal): Promise<{ notes: Note[]; complete: boolean }> {
    const notes = new Map<number, Note>()
    let newest: string | null | undefined
    for (let page = 1; page <= SNAPSHOT_NOTE_PAGES; page++) {
      const rows = await this.notesPage(path, page, signal)
      for (const note of rows) {
        if (note.system) continue
        newest ??= note.created_at
        notes.set(note.id, note)
      }
      if (rows.length < PAGE_SIZE) return { notes: [...notes.values()].reverse(), complete: true }
      const boundary = newest !== undefined && rows.some((note) => note.created_at !== newest)
      if (notes.size >= COMMENT_LIMIT && boundary) return { notes: [...notes.values()].reverse(), complete: true }
    }
    return { notes: [...notes.values()].reverse(), complete: false }
  }

  private async notesPage(path: string, page: number, signal: AbortSignal): Promise<Note[]> {
    const query = new URLSearchParams({ order_by: 'created_at', sort: 'desc', per_page: String(PAGE_SIZE), page: String(page) })
    return parse(z.array(Note), await this.get(`${path}/notes?${query}`, signal))
  }

  private structuredComment(note: Note, project: string, url: string) {
    const body = note.body ?? ''
    const images = gitlabImages(body, this.base, project).slice(0, MAX_TASK_IMAGES).map((image) => ({ id: `${note.id}:${image.id}`, name: image.name }))
    const markdown = absoluteUploads(body, this.base, project)
    // The same numeric id person() reports for viewer, reporter and assignees.
    const authorId = note.author?.id === undefined ? undefined : String(note.author.id)
    const bot = note.author?.bot === true || TOKEN_BOT.test(note.author?.username ?? '')
    return {
      id: String(note.id), author: note.author?.username ?? '', ...(authorId ? { authorId } : {}), ...(bot ? { bot } : {}),
      createdAt: time(note.created_at), updatedAt: time(note.updated_at), url: `${url}#note_${note.id}`,
      markdown: markdown.slice(0, 50_000), truncated: markdown.length > 50_000, ...(images.length ? { images } : {})
    }
  }

  async commentChanges(key: string, signal: AbortSignal, options: SourceCommentOptions): Promise<SourceCommentPage> {
    const { row, project, path } = await this.row(key, signal)
    const comments = new Map<string, SourceComment>()
    for (let page = 1; ; page++) {
      if (page > 1000) throw new SourceError('response-too-large', 'Comment history is too large')
      const rows = await this.notesPage(path, page, signal)
      for (const note of rows) {
        if (!note.system) comments.set(String(note.id), SourceComment.parse(this.structuredComment(note, project, row.web_url)))
      }
      if (rows.length < PAGE_SIZE || rows.some((note) => (time(note.created_at) ?? Infinity) < options.checkpoint.createdAt)) break
    }
    return commentPage([...comments.values()], options)
  }

  async transitions(key: string, signal: AbortSignal): Promise<SourceTransitions> {
    const { row, project } = await this.row(key, signal)
    const viewer = await this.viewer(signal)
    // Facts only: whether the issue is the user's to write to is Antumi's to decide.
    const facts = { ...(viewer ? { viewer } : {}), ...ownershipFacts(row), type: kindOf(row), scope: { id: project, name: project } }
    return { ...statusOf(row), options: moves(row).map(({ id, name, action, category }) => ({ id, name, action, category })), ...facts }
  }

  // Left out when GitLab will not say who the token is. Anything else fails the read, a rate limit
  // too: a rule must not run unguarded because one request stumbled.
  private async viewer(signal: AbortSignal): Promise<SourceUser | undefined> {
    try {
      return person(parse(User, await this.get('/user', signal)))
    } catch (error) {
      if (error instanceof SourceError && (error.code === 'forbidden' || error.code === 'not-found')) return undefined
      throw error
    }
  }

  async transition(key: string, id: string, signal: AbortSignal): Promise<SourceStatusResult> {
    const { row, path } = await this.row(key, signal)
    const move = moves(row).find((candidate) => candidate.id === id)
    if (!move) throw new SourceError('request-failed', `GitLab 上的 ${key} 现在不能这样改状态，请刷新后重试`)
    return statusOf(parse(IssueRow, await this.send('PUT', path, { state_event: move.event }, signal)))
  }

  // GitLab takes the Markdown as it is. Mentions are written as @username, looked up by id so a
  // renamed account is still reached.
  async comment(key: string, markdown: string, mentions: readonly SourceUser[], signal: AbortSignal): Promise<SourceCommentResult> {
    // Reading first tells a missing issue (not-found) from a token that cannot write (forbidden).
    const { row, path } = await this.row(key, signal)
    const usernames: string[] = []
    for (const mention of mentions) {
      const username = await this.username(mention, signal)
      if (username && !usernames.includes(username)) usernames.push(username)
    }
    const body = usernames.length ? `${usernames.map((username) => `@${username}`).join(' ')} ${markdown}` : markdown
    const created = parse(Note, await this.send('POST', `${path}/notes`, { body }, signal))
    return { id: String(created.id), url: `${row.web_url}#note_${created.id}` }
  }

  private async username(user: SourceUser, signal: AbortSignal): Promise<string | null> {
    const valid = (name: string | undefined) => (name && /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/.test(name) ? name : null)
    if (!/^[1-9][0-9]*$/.test(user.id)) return valid(user.name)
    try {
      return valid(parse(User, await this.get(`/users/${user.id}`, signal)).username)
    } catch (error) {
      if (error instanceof SourceError && (error.code === 'not-found' || error.code === 'forbidden')) return valid(user.name)
      throw error
    }
  }

  download(image: GitLabImage, signal: AbortSignal): Promise<Uint8Array> {
    return downloadGitLabImage(this.base, image, this.credentials.token, signal, this.fetchImpl)
  }

  // Re-reads the note so an id never names an address by itself.
  async commentImage(key: string, id: string, signal: AbortSignal): Promise<{ name: string; bytes: Uint8Array }> {
    const parsed = parseKey(key)
    const match = /^([1-9][0-9]*):([0-9a-f]{64})$/.exec(id)
    if (!match) throw new SourceError('not-found', 'Invalid GitLab comment image')
    const note = parse(Note, await this.get(`${issuePath(parsed)}/notes/${match[1]}`, signal))
    if (note.noteable_iid != null && String(note.noteable_iid) !== parsed.iid) throw new SourceError('not-found', 'The comment does not belong to this issue')
    const image = gitlabImages(note.body ?? '', this.base, parsed.project).find((candidate) => candidate.id === match[2])
    if (!image) throw new SourceError('not-found', 'The image is no longer in the GitLab comment')
    return { name: image.name, bytes: await this.download(image, signal) }
  }

  private get(pathAndQuery: string, signal: AbortSignal): Promise<unknown> {
    return this.request('GET', pathAndQuery, signal, undefined, failure)
  }

  private send(method: 'PUT' | 'POST', path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    return this.request(method, path, signal, JSON.stringify(body), writeFailure)
  }

  private async request(method: string, pathAndQuery: string, signal: AbortSignal, body: string | undefined, fail: (response: Response) => Promise<SourceError>): Promise<unknown> {
    let response: Response
    try {
      response = await this.fetchImpl(`${this.base}/api/v4${pathAndQuery}`, {
        method,
        headers: {
          Accept: 'application/json',
          // Not `Authorization: Bearer`: GitLab before 12.2 reads that only as an OAuth token and
          // answers 401 to a personal access token.
          'PRIVATE-TOKEN': this.credentials.token,
          'User-Agent': 'Antumi',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        // Never carry the token to wherever a redirect points.
        redirect: 'manual'
      })
    } catch (error) {
      throw new SourceError('request-failed', error instanceof Error ? error.message : String(error))
    }
    if (REDIRECTS.has(response.status)) {
      await response.body?.cancel()
      let target = ''
      try {
        target = new URL(response.headers.get('location') ?? '', this.base).origin
      } catch { /* The message works without it. */ }
      throw new SourceError('request-failed', `GitLab 地址发生了跳转${target ? `（到 ${target}）` : ''}，请在设置里填写跳转后的实例地址，例如改用 https://`)
    }
    if (!response.ok) throw await fail(response)
    return readJson(response)
  }
}
