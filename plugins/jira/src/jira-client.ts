import { z } from 'zod'
import { commentState, commentPage, SourceComment, type SourceCommentState, type SourceCommentOptions, type SourceCommentPage } from '@antumi/plugin-sdk'
import { adfToMarkdown, escapeLinkText, type MediaDescriber } from './jira-adf.js'
import { isImageAttachment } from './jira-snapshot.js'
import { ISSUE_STATUS_CATEGORIES, MAX_TASK_IMAGES, type SourceCommentResult, type SourceIssue, type SourceStatusResult, type SourceTransitions, type SourceUser } from '@antumi/plugin-sdk'
import type { AdfDocument } from './markdown-adf.js'
import { SourceError } from '@antumi/plugin-sdk'

// On a Server, `email` holds the username and `token` the password.
export type JiraCredentials = { site: string; email: string; token: string }
export type JiraDeployment = 'cloud' | 'server'

export const NO_WRITEBACK = '这个 Jira 连接不支持回写。'

export type JiraComment = { author: string; created: number | null; body: unknown }
export type JiraAttachment = { id: string; filename: string; mimeType: string; size: number }
export type JiraIssue = SourceIssue & {
  commentState?: SourceCommentState
  // ADF from Cloud; Markdown text from a Server, which writes wiki markup.
  description: unknown
  // The latest comments, oldest first; `commentTotal` says how many the issue has in all.
  comments: JiraComment[]
  commentTotal: number
  attachments: JiraAttachment[]
}

export type JiraApi = {
  // Cloud or a self-hosted Server (Data Center too); a client that does not say is Cloud.
  deployment?(signal: AbortSignal): Promise<JiraDeployment>
  commentChanges?(key: string, signal: AbortSignal, options: SourceCommentOptions): Promise<SourceCommentPage>
  myself(signal: AbortSignal): Promise<{ displayName: string }>
  search(jql: string, signal: AbortSignal): Promise<SourceIssue[]>
  issue(key: string, signal: AbortSignal): Promise<JiraIssue>
  // An attachment's bytes, at most `limit` of them; what they are is for the caller to check.
  download(attachmentId: string, limit: number, signal: AbortSignal): Promise<Uint8Array>
  // Writing back: the issue's status and the transitions open to it now, with whose it is and what
  // it is, a move by transition id, and a comment.
  transitions?(key: string, signal: AbortSignal): Promise<SourceTransitions>
  transition?(key: string, id: string, signal: AbortSignal): Promise<SourceStatusResult>
  addComment?(key: string, body: AdfDocument, signal: AbortSignal): Promise<SourceCommentResult>
}

// Jira's own key format; anything else in a reply is dropped before it can reach a URL.
export const JIRA_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/

export const TIMEOUT_MS = 15_000
// A hostile or broken server must not make core buffer or parse without bound.
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const MAX_ERROR_BYTES = 64 * 1024
// An inbox is for reading, not for paging through a whole project.
export const SEARCH_LIMIT = 200
export const PAGE_SIZE = 100
export const COMMENT_LIMIT = 20
export const SUMMARY_FIELDS = 'summary,status,priority,issuetype,project,updated,assignee,reporter'
export const ISSUE_FIELDS = `${SUMMARY_FIELDS},description,attachment`
// The status a move starts from, and in the same reply whose the issue is and what it is.
const FACT_FIELDS = 'status,assignee,reporter,issuetype,project'

// Loopback, or an IPv4 literal of a private or link-local network: a self-hosted Jira often has
// only plain http there, and its traffic does not cross the internet.
function intranet(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return false
  const [a = -1, b = -1] = parts.map(Number)
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
}

// Origin only, port included; plain http is refused away from the intranet unless the user opted
// in, since the credential rides in every request.
export function normalizeSite(input: string, allowHttp: boolean = false): string {
  const text = input.trim()
  let url: URL
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    throw new SourceError('invalid-settings', `not a site address: ${input}`)
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (allowHttp || intranet(url.hostname)))) {
    throw new SourceError('invalid-settings', 'Jira 站点需要用 https；内网 IP 地址（如 192.168.1.10）可以用 http，其他 http 地址要在「连接安全」里选「允许任意 http 地址」')
  }
  return url.origin
}

const Named = z.object({ name: z.string() })
const Id = z.union([z.string(), z.number()]).transform(String)
const Person = z.object({ accountId: z.string().nullish(), displayName: z.string().nullish() }).nullish().catch(undefined)
const SummaryFields = z.object({
  summary: z.string().nullish(),
  assignee: Person,
  reporter: Person,
  status: Named.extend({ statusCategory: z.object({ key: z.string() }).nullish() }).nullish(),
  priority: Named.nullish(),
  // The type's id and the project are for writeback lanes only: an odd one must not cost the inbox.
  issuetype: Named.extend({ id: Id.nullish().catch(undefined) }).nullish(),
  project: z.object({ key: z.string(), name: z.string().catch('') }).nullish().catch(undefined),
  updated: z.string().nullish()
})
export const IssueRow = z.object({ key: z.string(), fields: SummaryFields })
const SearchPage = z.object({
  issues: z.array(IssueRow),
  nextPageToken: z.string().nullish(),
  isLast: z.boolean().nullish()
})
const Attachments = z
  .array(
    z.object({
      id: z.union([z.string(), z.number()]).transform(String),
      filename: z.string(),
      mimeType: z.string().catch(''),
      size: z.number().catch(0)
    })
  )
  .nullish()
const IssueDetail = IssueRow.extend({
  fields: SummaryFields.extend({
    description: z.unknown(),
    attachment: Attachments
  })
})
const AttachmentFields = z.object({ fields: z.object({ attachment: Attachments }) })
export const CommentPage = z.object({
  comments: z.array(
    z.object({
      id: z.string().optional(), updated: z.string().nullish(), self: z.string().optional(),
      // accountId is what viewer, reporter and assignees go by; accountType 'app' is a bot or an integration. Read leniently, as only the author's identity hangs on them.
      author: z.object({ displayName: z.string(), accountId: z.string().nullish().catch(undefined), accountType: z.string().nullish().catch(undefined) }).nullish(),
      created: z.string().nullish(),
      body: z.unknown()
    })
  ),
  total: z.number().nullish()
})
const TenantInfo = z.object({ cloudId: z.string() })
const ErrorBody = z.object({ errorMessages: z.array(z.string()).optional() })
const StatusRow = Named.extend({ id: z.union([z.string(), z.number()]).transform(String).nullish(), statusCategory: z.object({ key: z.string() }).nullish() })
// accountId is Jira Cloud's; a Server install has none.
const Viewer = z.object({ accountId: z.string().nullish().catch(undefined), displayName: z.string().nullish().catch(undefined) })
// null is Jira saying there is no one; a field left out, or of a shape not known, says nothing.
const IssueFacts = z.object({
  key: z.string(),
  fields: z.object({
    status: StatusRow.nullish(),
    assignee: Person,
    reporter: Person,
    issuetype: z.object({ id: Id.nullish(), name: z.string().nullish() }).nullish().catch(undefined),
    project: z.object({ key: z.string().nullish(), name: z.string().nullish() }).nullish().catch(undefined)
  })
})
const TransitionList = z.object({
  transitions: z.array(
    z.object({
      id: z.union([z.string(), z.number()]).transform(String),
      name: z.string().catch(''),
      isAvailable: z.boolean().nullish(),
      to: StatusRow.nullish(),
      // With expand=transitions.fields: the transition screen's fields, by field id.
      fields: z.record(z.string(), z.object({ required: z.boolean().catch(false), hasDefaultValue: z.boolean().catch(false) }).catch({ required: false, hasDefaultValue: false })).nullish()
    })
  )
})
const CreatedComment = z.object({ id: z.union([z.string(), z.number()]).transform(String) })
// What Jira says when a write is refused; the fields map holds a message per field it wanted.
const WriteErrorBody = z.object({
  errorMessages: z.array(z.string()).catch([]),
  errors: z.record(z.string(), z.string()).catch({}),
  message: z.string().catch('')
})
const MAX_OPTIONS = 100
const WRITE_TOKEN_HINT = '请用有写权限的 API token 重新登录（带权限范围的 token 需要 write:jira-work）'

// A reply of the wrong shape means the address is not a Jira REST API.
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new SourceError('request-failed', 'unexpected reply from Jira')
  }
  return parsed.data
}

// Counted as they arrive: a Content-Length that lies does not get past the limit either.
export async function readBytes(response: Response, limit: number): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new SourceError('response-too-large', `Jira answered with more than ${limit} bytes`)
  }
  const reader = response.body?.getReader()
  if (!reader) {
    return new Uint8Array()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw new SourceError('response-too-large', `Jira answered with more than ${limit} bytes`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

async function readText(response: Response, limit: number): Promise<string> {
  return Buffer.from(await readBytes(response, limit)).toString('utf8')
}

// A sign-in page instead of JSON is the usual sign of a wrong site address.
export async function readJson(response: Response): Promise<unknown> {
  const text = await readText(response, MAX_RESPONSE_BYTES)
  try {
    return JSON.parse(text)
  } catch {
    throw new SourceError('request-failed', 'Jira did not answer with JSON')
  }
}

export function time(value: string | null | undefined): number | null {
  const ms = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? ms : null
}

const CATEGORY: Record<string, (typeof ISSUE_STATUS_CATEGORIES)[number]> = {
  new: 'todo',
  indeterminate: 'doing',
  done: 'done'
}

function statusOf(status: z.infer<typeof StatusRow> | null | undefined): SourceStatusResult {
  return { status: (status?.name ?? '').slice(0, 100), statusCategory: CATEGORY[status?.statusCategory?.key ?? ''] ?? 'unknown' }
}

// Jira's id for something, whole or not at all: one cut short would name something else.
function whole(id: string | null | undefined): string | undefined {
  return id && id.length <= 500 ? id : undefined
}

function named(id: string | null | undefined, name: string | null | undefined): SourceUser | undefined {
  const kept = whole(id)
  return kept ? { id: kept, name: (name ?? '').slice(0, 200) } : undefined
}

// Jira's own words go along, shortened: they say which permission or field it wanted.
function brief(parts: readonly string[]): string {
  const text = parts.map((part) => part.trim()).filter(Boolean).join('；').replace(/\s+/g, ' ')
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

export function summarize(site: string, row: z.infer<typeof IssueRow>): SourceIssue | null {
  if (!JIRA_KEY_PATTERN.test(row.key)) {
    return null
  }
  const { fields } = row
  const assignee = fields.assignee?.displayName?.trim().slice(0, 200)
  const reporter = fields.reporter?.displayName?.trim().slice(0, 200)
  const typeId = whole(fields.issuetype?.id)
  const scope = named(fields.project?.key, fields.project?.name)
  return {
    key: row.key,
    title: fields.summary ?? '',
    url: `${site}/browse/${row.key}`,
    status: fields.status?.name ?? '',
    statusCategory: CATEGORY[fields.status?.statusCategory?.key ?? ''] ?? 'unknown',
    type: fields.issuetype?.name ?? '',
    priority: fields.priority?.name ?? null,
    updatedAt: time(fields.updated),
    ...(fields.assignee === null ? { assigneeNames: [] } : assignee ? { assigneeNames: [assignee] } : {}),
    ...(reporter ? { reporterName: reporter } : {}),
    ...(typeId ? { typeId } : {}),
    ...(scope ? { scope } : {})
  }
}

export async function failure(response: Response): Promise<SourceError> {
  let detail = ''
  try {
    detail = ErrorBody.parse(JSON.parse(await readText(response, MAX_ERROR_BYTES))).errorMessages?.join('; ') ?? ''
  } catch {
    // An error page that is not Jira's JSON: the status code alone has to do.
    detail = ''
  }
  const message = detail || `Jira answered ${response.status}`
  switch (response.status) {
    case 400:
      return new SourceError('bad-query', message)
    case 401:
      return new SourceError('auth-failed', message)
    case 403:
      return new SourceError('forbidden', message)
    case 404:
      return new SourceError('not-found', message)
    default:
      return new SourceError('request-failed', message)
  }
}

export type RawComment = z.infer<typeof CommentPage>['comments'][number]
type BodyRenderer = (body: unknown, options: { describeMedia: MediaDescriber }) => string

// An image pasted into a comment is an attachment of the issue, found by its file name as in the
// description; the comment lists it by attachment id for Antumi to fetch when it is sent on.
export function structuredComment(site: string, comment: RawComment, key: string, attachments: readonly JiraAttachment[], render: BodyRenderer) {
  const images: { id: string; name: string }[] = []
  const markdown = render(comment.body, { describeMedia: (name) => {
    const file = attachments.find((attachment) => attachment.filename === name)
    const label = escapeLinkText(name ?? '文件')
    if (!file || !isImageAttachment(file)) return `（附件：${label}）`
    if (images.length < MAX_TASK_IMAGES && !images.some((image) => image.id === file.id)) images.push({ id: file.id, name: file.filename })
    return `（图片：${label}）`
  } })
  const authorId = whole(comment.author?.accountId)
  return { id: comment.id ?? '', author: comment.author?.displayName ?? '', ...(authorId ? { authorId } : {}), ...(comment.author?.accountType === 'app' ? { bot: true } : {}), createdAt: time(comment.created), updatedAt: time(comment.updated),
    url: `${site}/browse/${encodeURIComponent(key)}${comment.id ? `?focusedCommentId=${encodeURIComponent(comment.id)}` : ''}`, markdown: markdown.slice(0, 50_000), truncated: markdown.length > 50_000,
    ...(images.length ? { images } : {}) }
}

// Every comment back to the checkpoint, newest first, a hundred a page. A page that came back
// oldest first (an orderBy the server ignored) cannot say where the checkpoint is, so paging goes on.
export async function commentsSince(page: (query: URLSearchParams) => Promise<unknown>, checkpoint: number): Promise<RawComment[]> {
  const raw: RawComment[] = []
  for (let startAt = 0; ; startAt += 100) {
    const query = new URLSearchParams({ orderBy: '-created', maxResults: '100', startAt: String(startAt) })
    const { comments, total } = parse(CommentPage, await page(query))
    raw.push(...comments)
    const newestFirst = (time(comments[0]?.created) ?? 0) >= (time(comments.at(-1)?.created) ?? 0)
    if (comments.length < 100 || (total != null && startAt + comments.length >= total) || (newestFirst && comments.some((comment) => (time(comment.created) ?? Infinity) < checkpoint))) break
    if (startAt >= 100_000) throw new SourceError('response-too-large', 'Comment history is too large')
  }
  return raw
}

type WriteKind = 'transition' | 'comment'
type Write = { method: 'POST'; body: unknown }

// A refused write, in words that say what to do. A scoped token without write:jira-work is turned
// down by the gateway with 401 "scope does not match"; a missing project permission is 403, or 400
// on a transition.
async function writeFailure(response: Response, kind: WriteKind, key: string): Promise<SourceError> {
  let body: z.infer<typeof WriteErrorBody> = { errorMessages: [], errors: {}, message: '' }
  try {
    body = WriteErrorBody.parse(JSON.parse(await readText(response, MAX_ERROR_BYTES)))
  } catch {
    // Not Jira's JSON: the status code alone has to do.
  }
  const said = brief([...body.errorMessages, body.message])
  const fields = brief(Object.values(body.errors))
  const suffix = (text: string) => (text ? `（Jira：${text}）` : '')
  const action = kind === 'transition' ? '修改这个事项的状态' : '在这个事项下发评论'
  const forbidden = new SourceError('forbidden', `没有权限${action}：${WRITE_TOKEN_HINT}，并确认你在 Jira 项目里有 ${kind === 'transition' ? 'Transition Issues' : 'Add Comments'} 权限。${suffix(said)}`)
  switch (response.status) {
    case 401:
      return /scope/i.test(said) ? forbidden : new SourceError('auth-failed', `Jira 不接受当前的 API token，请重新登录。${suffix(said)}`)
    case 403:
      return forbidden
    case 404:
      return new SourceError('not-found', `在 Jira 里找不到 ${key}，或者当前账号看不到它。`)
    case 400:
      if (/permission/i.test(said)) return forbidden
      if (kind === 'transition' && fields) return new SourceError('request-failed', `流转到这个状态需要先填写字段，请到 Jira 里操作。${suffix(fields)}`)
      return new SourceError('request-failed', `Jira 拒绝了这次${kind === 'transition' ? '状态修改' : '评论'}。${suffix(said || fields)}`)
    case 409:
      return new SourceError('request-failed', `${key} 刚被别人修改过，请稍后重试。`)
    case 413:
      return new SourceError('request-failed', `评论太长，或者 ${key} 的评论数已达到 Jira 的上限。`)
    default:
      return new SourceError('request-failed', `Jira 回复 ${response.status}，没有${action}。`)
  }
}

// Jira Cloud's REST API with an email + API token. A scoped token only works through the
// api.atlassian.com gateway, so a 401 on the site itself is retried there once.
export class JiraClient implements JiraApi {
  private base: string

  constructor(
    private readonly credentials: JiraCredentials,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.base = credentials.site
  }

  async myself(signal: AbortSignal): Promise<{ displayName: string }> {
    return parse(z.object({ displayName: z.string() }), await this.get('/rest/api/3/myself', signal))
  }

  async search(jql: string, signal: AbortSignal): Promise<SourceIssue[]> {
    const issues: SourceIssue[] = []
    let pageToken: string | null = null
    do {
      const query = new URLSearchParams({ jql, fields: SUMMARY_FIELDS, maxResults: String(PAGE_SIZE) })
      if (pageToken) {
        query.set('nextPageToken', pageToken)
      }
      const page = parse(SearchPage, await this.get(`/rest/api/3/search/jql?${query}`, signal))
      issues.push(...page.issues.flatMap((row) => summarize(this.credentials.site, row) ?? []))
      pageToken = page.isLast ? null : (page.nextPageToken ?? null)
    } while (pageToken && issues.length < SEARCH_LIMIT)
    return issues.slice(0, SEARCH_LIMIT)
  }

  async issue(key: string, signal: AbortSignal): Promise<JiraIssue> {
    const path = `/rest/api/3/issue/${encodeURIComponent(key)}`
    const row = parse(IssueDetail, await this.get(`${path}?${new URLSearchParams({ fields: ISSUE_FIELDS })}`, signal))
    const summary = summarize(this.credentials.site, row)
    if (!summary) {
      throw new SourceError('request-failed', 'Jira answered with a malformed issue key')
    }
    // The issue's own comment field is not guaranteed to hold the newest ones; this endpoint is.
    const query = new URLSearchParams({ orderBy: '-created', maxResults: String(COMMENT_LIMIT) })
    const page = parse(CommentPage, await this.get(`${path}/comment?${query}`, signal))
    const attachments = row.fields.attachment ?? []
    const structured = page.comments.map((comment) => SourceComment.safeParse(this.structuredComment(comment, key, attachments)))
    let state = structured.every((value) => value.success) ? commentState(structured.flatMap((value) => value.data ? [value.data] : [])) : undefined
    if (state && page.comments.length === COMMENT_LIMIT && page.comments.every((comment) => time(comment.created) === state?.checkpoint.createdAt)) {
      const complete = await this.commentChanges(key, signal, { checkpoint: { createdAt: state.checkpoint.createdAt, ids: [] }, continuation: null })
      state = { ...state, checkpoint: complete.checkpoint }
    }
    return {
      ...summary,
      ...(state ? { commentState: state } : {}),
      description: row.fields.description,
      comments: page.comments
        .map((comment) => ({ author: comment.author?.displayName ?? '', created: time(comment.created), body: comment.body }))
        .reverse(),
      commentTotal: page.total ?? page.comments.length,
      attachments: row.fields.attachment ?? []
    }
  }

  private structuredComment(comment: RawComment, key: string, attachments: readonly JiraAttachment[]) {
    return structuredComment(this.credentials.site, comment, key, attachments, adfToMarkdown)
  }

  // The issue's attachments, asked for only when a comment holds a file to match against them.
  private async attachments(key: string, raw: readonly RawComment[], signal: AbortSignal): Promise<JiraAttachment[]> {
    if (!raw.some((comment) => JSON.stringify(comment.body ?? null).includes('"media'))) return []
    const query = new URLSearchParams({ fields: 'attachment' })
    return parse(AttachmentFields, await this.get(`/rest/api/3/issue/${encodeURIComponent(key)}?${query}`, signal)).fields.attachment ?? []
  }

  async commentChanges(key: string, signal: AbortSignal, options: SourceCommentOptions): Promise<SourceCommentPage> {
    if (!JIRA_KEY_PATTERN.test(key)) throw new SourceError('not-found', 'Invalid Jira issue key')
    const raw = await commentsSince((query) => this.get(`/rest/api/3/issue/${encodeURIComponent(key)}/comment?${query}`, signal), options.checkpoint.createdAt)
    const attachments = await this.attachments(key, raw, signal)
    const comments = raw.map((comment) => SourceComment.parse(this.structuredComment(comment, key, attachments)))
    return commentPage(comments, options)
  }

  // The issue's status and the moves open to it, with the facts Antumi tells whose it is by: the
  // account these calls run as, who it is assigned to and reported by, its type and its project.
  // Facts only, and only those Jira gave: one it did not is left out, never guessed.
  async transitions(key: string, signal: AbortSignal): Promise<SourceTransitions> {
    const fields = await this.facts(key, signal)
    const [options, viewer] = await Promise.all([this.options(key, fields.status, signal), this.viewer(signal)])
    const statusId = whole(fields.status?.id)
    // People go by accountId, as the viewer does; a Server user has none, which says nothing.
    const assignee = named(fields.assignee?.accountId, fields.assignee?.displayName)
    const assignees = fields.assignee === null ? [] : assignee ? [assignee] : undefined
    const reporter = fields.reporter === null ? null : named(fields.reporter?.accountId, fields.reporter?.displayName)
    const type = named(fields.issuetype?.id, fields.issuetype?.name)
    const scope = named(fields.project?.key, fields.project?.name)
    return {
      ...statusOf(fields.status),
      options,
      ...(statusId ? { statusId } : {}),
      ...(viewer ? { viewer } : {}),
      ...(assignees ? { assignees } : {}),
      ...(reporter !== undefined ? { reporter } : {}),
      ...(type ? { type } : {}),
      ...(scope ? { scope } : {})
    }
  }

  // Only a transition Jira offers right now: an id from an older list would fail with a vaguer 400.
  async transition(key: string, id: string, signal: AbortSignal): Promise<SourceStatusResult> {
    const options = await this.options(key, (await this.facts(key, signal)).status, signal)
    const option = options.find((candidate) => candidate.id === id)
    if (!option) {
      throw new SourceError('request-failed', `${key} 现在不能这样流转，状态可能已在 Jira 里被改过，请刷新后重选。`)
    }
    const path = `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`
    const response = await this.send(path, signal, 'application/json', { method: 'POST', body: { transition: { id } } }, (failed) => writeFailure(failed, 'transition', key))
    await response.body?.cancel()
    // Post functions may move it on again; what Jira holds afterwards is the answer.
    return statusOf((await this.facts(key, signal)).status)
  }

  // The transitions open to the issue now, as Jira lists them for this user; one leading back to the
  // current status (a self loop) is not a move, nor one whose screen asks for a field with no
  // default (a resolution, say), which Antumi cannot fill and Jira would refuse.
  private async options(key: string, status: z.infer<typeof StatusRow> | null | undefined, signal: AbortSignal): Promise<SourceTransitions['options']> {
    const current = statusOf(status).status
    const path = `/rest/api/3/issue/${encodeURIComponent(key)}/transitions?expand=transitions.fields`
    const { transitions } = parse(TransitionList, await this.get(path, signal))
    const options = transitions.flatMap((transition) => {
      const to = transition.to
      const name = (to?.name ?? '').trim().slice(0, 100)
      const id = transition.id.slice(0, 500)
      const here = to?.id && status?.id ? to.id === status.id : name === current
      const asks = Object.values(transition.fields ?? {}).some((field) => field.required && !field.hasDefaultValue)
      if (transition.isAvailable === false || !id || !name || here || asks) return []
      const action = transition.name.trim().slice(0, 100)
      const toStatusId = whole(to?.id)
      return [{ id, name, ...(action && action.toLowerCase() !== name.toLowerCase() ? { action } : {}), category: statusOf(to).statusCategory, ...(toStatusId ? { toStatusId } : {}) }]
    })
    return options.slice(0, MAX_OPTIONS)
  }

  // Who these calls run as. A token that reads the issue but not its own profile leaves it out, as
  // a Server with no accountId does; any other failure stops the call, so that a passing fault is
  // not taken for an account Jira cannot name.
  private async viewer(signal: AbortSignal): Promise<SourceUser | undefined> {
    try {
      const reply = Viewer.safeParse(await this.get('/rest/api/3/myself', signal))
      return reply.success ? named(reply.data.accountId, reply.data.displayName) : undefined
    } catch (error) {
      if (error instanceof SourceError && (error.code === 'forbidden' || error.code === 'auth-failed' || error.code === 'not-found')) return undefined
      throw error
    }
  }

  async addComment(key: string, body: AdfDocument, signal: AbortSignal): Promise<SourceCommentResult> {
    if (!JIRA_KEY_PATTERN.test(key)) throw new SourceError('not-found', `${key} 不是 Jira 事项编号`)
    const path = `/rest/api/3/issue/${encodeURIComponent(key)}/comment`
    const response = await this.send(path, signal, 'application/json', { method: 'POST', body: { body } }, (failed) => writeFailure(failed, 'comment', key))
    const { id } = parse(CreatedComment, await readJson(response))
    // The same id and link comment sync gives this comment, so Antumi knows it for its own.
    return { id, url: `${this.credentials.site}/browse/${encodeURIComponent(key)}?focusedCommentId=${encodeURIComponent(id)}` }
  }

  // One read for the status and for whose the issue is, so the two are of the same moment.
  private async facts(key: string, signal: AbortSignal): Promise<z.infer<typeof IssueFacts>['fields']> {
    if (!JIRA_KEY_PATTERN.test(key)) throw new SourceError('not-found', `${key} 不是 Jira 事项编号`)
    const query = new URLSearchParams({ fields: FACT_FIELDS })
    return parse(IssueFacts, await this.get(`/rest/api/3/issue/${encodeURIComponent(key)}?${query}`, signal)).fields
  }

  // Straight from the site, never through a redirect: the token must not follow one elsewhere.
  async download(attachmentId: string, limit: number, signal: AbortSignal): Promise<Uint8Array> {
    if (!/^\d+$/.test(attachmentId)) {
      throw new SourceError('request-failed', `not an attachment id: ${attachmentId}`)
    }
    const response = await this.send(`/rest/api/3/attachment/content/${attachmentId}?redirect=false`, signal, '*/*')
    return readBytes(response, limit)
  }

  private async get(pathAndQuery: string, signal: AbortSignal): Promise<unknown> {
    return readJson(await this.send(pathAndQuery, signal, 'application/json'))
  }

  // One successful response, trying the gateway once if the site turns the token down. A write is
  // safe to repeat there: a 401 means the site did nothing.
  private async send(pathAndQuery: string, signal: AbortSignal, accept: string, write?: Write, fail: (response: Response) => Promise<SourceError> = failure): Promise<Response> {
    const response = await this.request(`${this.base}${pathAndQuery}`, signal, accept, true, write)
    const gateway = response.status === 401 && this.base === this.credentials.site ? await this.gateway(signal) : null
    if (gateway) {
      await response.body?.cancel()
      const retried = await this.request(`${gateway}${pathAndQuery}`, signal, accept, true, write)
      if (!retried.ok) {
        throw await fail(retried)
      }
      this.base = gateway
      return retried
    }
    if (!response.ok) {
      throw await fail(response)
    }
    return response
  }

  // Loopback sites are test doubles, which have no gateway.
  private async gateway(signal: AbortSignal): Promise<string | null> {
    if (new URL(this.credentials.site).protocol !== 'https:') {
      return null
    }
    try {
      const response = await this.request(`${this.credentials.site}/_edge/tenant_info`, signal, 'application/json', false)
      if (!response.ok) {
        await response.body?.cancel()
        return null
      }
      const { cloudId } = parse(TenantInfo, await readJson(response))
      return `https://api.atlassian.com/ex/jira/${encodeURIComponent(cloudId)}`
    } catch {
      // No tenant info (a server install, a proxy in between): the original 401 stands.
      return null
    }
  }

  private async request(url: string, signal: AbortSignal, accept: string, authorized: boolean = true, write?: Write): Promise<Response> {
    const { email, token } = this.credentials
    const headers: Record<string, string> = { Accept: accept }
    if (authorized) {
      headers.Authorization = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`
    }
    if (write) {
      headers['Content-Type'] = 'application/json'
    }
    try {
      return await this.fetchImpl(url, {
        ...(write ? { method: write.method, body: JSON.stringify(write.body) } : {}),
        headers,
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        redirect: 'error'
      })
    } catch (error) {
      throw new SourceError('request-failed', error instanceof Error ? error.message : String(error))
    }
  }
}
