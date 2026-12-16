import { z } from 'zod'
import { commentState, commentPage, SourceComment, type SourceCommentOptions, type SourceCommentPage } from '@antumi/plugin-sdk'
import { MAX_ISSUE_TITLE_LENGTH, MAX_SNAPSHOT_LENGTH, MAX_SOURCE_IMAGE_BYTES, MAX_TASK_IMAGES, SourceError, type SourceFetchOptions, type SourceIssue, type SourceIssueDetail, type SourceSettings, type SourceUser } from '@antumi/plugin-sdk'
import { htmlToMarkdown, imageName, imageSources, imageUrl, otherImage, zentaoImage, type ZentaoImage } from './zentao-images.js'
import { downloadZentaoImage } from './zentao-image-download.js'

export type ItemKind = 'task' | 'bug' | 'story'
const Account = z.union([z.string(), z.object({ account: z.string().optional(), realname: z.string().optional() })]).nullish()
const Id = z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]*$/)]).transform(String)
const Hours = z.union([z.number(), z.string()]).nullish().transform((value) => { const hours = Number(value ?? 0); return Number.isFinite(hours) ? hours : 0 })
const Row = z.object({
  id: Id, name: z.string().optional(), title: z.string().optional(), status: z.string(),
  pri: z.union([z.string(), z.number()]).nullish(), assignedTo: Account,
  lastEditedDate: z.string().nullish(), editedDate: z.string().nullish(), openedDate: z.string().nullish(),
  desc: z.string().nullish(), steps: z.string().nullish(), spec: z.string().nullish(), verify: z.string().nullish(),
  deleted: z.union([z.boolean(), z.number(), z.string()]).optional(),
  // Task fields the status moves need: hours to report, and whether it is a parent task.
  left: Hours, estimate: Hours, consumed: Hours, realStarted: z.string().nullish(),
  isParent: z.union([z.boolean(), z.number(), z.string()]).optional(), parent: z.union([z.number(), z.string(), z.array(z.unknown())]).nullish(),
  // Whose the item is and where it sits. Antumi can do without them, so a shape this does not know
  // reads as not given rather than failing the sync.
  openedBy: Account.catch(undefined), mode: z.string().nullish().catch(undefined), team: z.unknown().optional(),
  execution: Id.optional().catch(undefined), executionName: z.string().nullish().catch(undefined),
  product: Id.optional().catch(undefined), productName: z.string().nullish().catch(undefined),
  actions: z.union([
    z.array(z.object({ id: Id.optional(), comment: z.string().nullish(), actor: Account, date: z.string().nullish() })),
    z.record(z.string(), z.object({ id: Id.optional(), comment: z.string().nullish(), actor: Account, date: z.string().nullish() }))
  ]).optional()
})
export type ZentaoRow = z.infer<typeof Row>
const Page = z.object({
  page: z.coerce.number().int().positive(), total: z.coerce.number().int().nonnegative(), limit: z.coerce.number().int().positive(),
  tasks: z.array(Row).optional(), bugs: z.array(Row).optional(), stories: z.array(Row).optional()
})
const Deleted = z.union([z.boolean(), z.number(), z.string()]).optional()
const ExecutionPage = z.object({
  page: z.coerce.number().int().positive(), total: z.coerce.number().int().nonnegative(), limit: z.coerce.number().int().positive(),
  executions: z.array(z.object({ id: Id, status: z.string().optional(), deleted: Deleted }))
})
const Profile = z.object({ profile: z.object({ account: z.string().min(1), realname: z.string().optional() }) })
export const plural: Record<ItemKind, 'tasks' | 'bugs' | 'stories'> = { task: 'tasks', bug: 'bugs', story: 'stories' }
export const titles: Record<ItemKind, string> = { task: '任务', bug: 'Bug', story: '需求' }
// What became of each image of a snapshot: sent along, left for a later fetch, failed on the way,
// or past the count or size limit.
type ImageOutcome = 'saved' | 'deferred' | 'failed' | 'skipped'
const IMAGE_CONCURRENCY = 3
// Antumi gives a fetch 120 seconds; images that are slow past this are noted, not waited for.
const IMAGES_BUDGET_MS = 60_000

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new SourceError('request-failed', '禅道返回了无法识别的数据，请确认使用 RESTful API v1')
  return result.data
}

export function account(value: z.infer<typeof Account>): string {
  return typeof value === 'string' ? value : value?.account ?? ''
}

// The same account everywhere a person is named, so the signed-in user can be matched to an assignee.
export function person(value: z.infer<typeof Account>): SourceUser | null {
  const id = account(value)
  if (!id || id.length > 500) return null
  const name = typeof value === 'string' ? '' : value?.realname ?? ''
  return { id, name: (name || id).slice(0, 200) }
}

// A task sits in an execution, a bug or a story in a product. A list row carries the ID only.
export function scope(kind: ItemKind, row: ZentaoRow): SourceIssue['scope'] {
  const id = kind === 'task' ? row.execution : row.product
  const name = kind === 'task' ? row.executionName : row.productName
  return id ? { id, name: (name || id).slice(0, 200) } : undefined
}

function time(value: string | null | undefined): number | null {
  const result = value && !value.startsWith('0000-') ? Date.parse(value) : NaN
  return Number.isFinite(result) ? result : null
}

// The names ZenTao's zh-cn interface shows, so rules can name a status as users see it.
const statusNames: Record<ItemKind, Record<string, string>> = {
  task: { wait: '未开始', doing: '进行中', done: '已完成', pause: '已暂停', cancel: '已取消', closed: '已关闭' },
  bug: { active: '激活', resolved: '已解决', closed: '已关闭' },
  story: { draft: '草稿', reviewing: '评审中', active: '激活', changing: '变更中', closed: '已关闭' }
}

export function statusName(kind: ItemKind, state: string): string {
  return (statusNames[kind][state] ?? state).slice(0, 100)
}

export function category(kind: ItemKind, state: string): SourceIssue['statusCategory'] {
  if (['closed', 'cancel', 'canceled', 'done'].includes(state) || (kind === 'bug' && state === 'resolved')) return 'done'
  if (['doing', 'pause', 'changing', 'developing', 'testing'].includes(state)) return 'doing'
  if (['wait', 'active', 'draft', 'reviewing', 'changed'].includes(state)) return 'todo'
  return 'unknown'
}

function tooLarge(kind: ItemKind): string {
  return kind === 'task' ? '任务范围过大或分页异常，请把「指派给」设为 @me、状态范围设为「未完成」，或填写具体执行 ID' : '同步范围过大或分页异常，请缩小产品范围'
}

function deleted(value: z.infer<typeof Deleted>): boolean {
  return value === true || value === 1 || value === '1'
}

function inactiveExecution(status: string | undefined): boolean {
  return !!status && ['closed', 'cancel', 'canceled', 'done', 'suspended', 'pause', 'paused'].includes(status.toLowerCase())
}

function byUpdated(a: SourceIssue, b: SourceIssue): number {
  return (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
}

function compareIssues(a: SourceIssue, b: SourceIssue): number {
  return byUpdated(a, b) || a.key.localeCompare(b.key)
}

// A task should not normally be in two executions, but keep whichever version is newer, with a
// fixed tie-break so response order cannot change the chosen version.
function preferredIssue(candidate: SourceIssue, current: SourceIssue): boolean {
  const newer = (candidate.updatedAt ?? 0) - (current.updatedAt ?? 0)
  if (newer !== 0) return newer > 0
  return JSON.stringify(candidate) >= JSON.stringify(current)
}

function summary(kind: ItemKind, row: z.infer<typeof Row>, base: string): SourceIssue {
  const web = new URL(base)
  web.pathname = web.pathname.replace(/api\.php\/v1\/?$/, 'index.php')
  web.search = new URLSearchParams({ m: kind, f: 'view', [`${kind}ID`]: row.id }).toString()
  const within = scope(kind, row)
  return {
    key: `${kind}-${row.id}`, title: (row.name ?? row.title ?? `${titles[kind]} ${row.id}`).slice(0, MAX_ISSUE_TITLE_LENGTH),
    url: web.href, status: statusName(kind, row.status), statusCategory: category(kind, row.status),
    type: titles[kind], priority: row.pri == null || String(row.pri) === '0' ? null : `P${row.pri}`.slice(0, 100),
    updatedAt: time(row.lastEditedDate ?? row.editedDate ?? row.openedDate),
    typeId: kind, ...(within ? { scope: within } : {})
  }
}

// Antumi gives a list 20 seconds; past this, say the scope is too large rather than time out.
const LIST_BUDGET_MS = 15_000
// Keep the number of parallel execution requests modest so a big site does not flood ZenTao.
const EXECUTION_CONCURRENCY = 4
// Failures that belong to one execution while syncing all executions: skip it and keep the rest.
const SKIPPABLE_EXECUTION_ERRORS = new Set(['forbidden', 'not-found', 'bad-query', 'request-failed', 'response-too-large'])
const NO_ACCESS = '禅道账号没有访问该数据的权限，请在禅道为账号开通对应执行 / 产品的查看权限'

type ListState = { found: Map<string, SourceIssue>; seen: Set<string> }

function trimFound(found: Map<string, SourceIssue>): void {
  if (found.size <= 200) return
  const top = [...found.values()].sort(compareIssues).slice(0, 200)
  found.clear()
  for (const issue of top) found.set(issue.key, issue)
}

export class ZentaoClient {
  constructor(private readonly base: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}

  async profile(signal: AbortSignal) {
    return parse(Profile, await this.get('/user', signal)).profile
  }

  async list(kind: ItemKind, settings: SourceSettings, signal: AbortSignal): Promise<SourceIssue[]> {
    const assignee = settings.assignee ?? ''
    // A task's assignee may be another account; read the profile once to recognise our own account.
    const self = assignee && (assignee === '@me' || kind === 'task') ? (await this.profile(signal)).account : null
    const owner = assignee === '@me' ? self ?? '' : assignee
    // An execution can hold tens of thousands of tasks, so let ZenTao filter them. assignedtome also
    // covers multi-person tasks, whose assignedTo ZenTao blanks, so those skip the local owner check.
    const mine = kind === 'task' && !!owner && (assignee === '@me' || owner === self)
    const status = kind !== 'task' ? null : mine ? 'assignedtome' : settings.state !== 'all' ? 'undone' : null
    const deadline = Date.now() + LIST_BUDGET_MS
    // An empty execution ID on a task source means every visible execution; bugs and stories still
    // belong to one product. The single path keeps its existing paging and error behavior.
    if (kind === 'task' && !settings.scopeId) return this.listAllTasks(settings, owner, mine, status, deadline, signal)
    const state: ListState = { found: new Map(), seen: new Set() }
    const path = kind === 'task' ? `/executions/${settings.scopeId}/tasks` : `/products/${settings.scopeId}/${plural[kind]}`
    await this.collectPath(kind, path, settings, owner, mine, status, state, deadline, signal, true)
    return [...state.found.values()].sort(byUpdated).slice(0, 200)
  }

  private async listAllTasks(settings: SourceSettings, owner: string, mine: boolean, status: string | null, deadline: number, signal: AbortSignal): Promise<SourceIssue[]> {
    const stop = new AbortController()
    const budget = new AbortController()
    const expired = () => budget.abort(new SourceError('bad-query', tooLarge('task')))
    const remaining = deadline - Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    if (remaining <= 0) expired()
    else timer = setTimeout(expired, remaining)
    const taskSignal = AbortSignal.any([signal, stop.signal, budget.signal])
    try {
      const ids = await this.executionIds(taskSignal, deadline, settings.state ?? 'active')
      const state: ListState = { found: new Map(), seen: new Set() }
      let succeeded = 0
      let firstFailure: unknown
      let fatal: unknown
      let budgetExceeded = budget.signal.aborted
      const visit = async (id: string) => {
        try {
          const local: ListState = { found: new Map(), seen: new Set() }
          await this.collectPath('task', `/executions/${id}/tasks`, settings, owner, mine, status, local, deadline, taskSignal, false)
          // Publish an execution's tasks only after all of its pages were read, and keep the newer
          // copy if a task somehow shows up in two executions.
          for (const issue of local.found.values()) {
            const current = state.found.get(issue.key)
            if (!current || preferredIssue(issue, current)) state.found.set(issue.key, issue)
          }
          succeeded += 1
        } catch (error) {
          if (fatal !== undefined) return
          const code = error instanceof SourceError ? error.code : ''
          if (signal.aborted || code === 'auth-failed') {
            fatal = error
            stop.abort()
            throw error
          }
          if (budget.signal.aborted || Date.now() >= deadline) { budgetExceeded = true; return }
          if (!SKIPPABLE_EXECUTION_ERRORS.has(code)) {
            fatal = error
            stop.abort()
            throw error
          }
          if (firstFailure === undefined) firstFailure = error
          console.error(`[antumi-zentao] execution ${id} skipped: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      for (let at = 0; at < ids.length; at += EXECUTION_CONCURRENCY) {
        if (budgetExceeded || Date.now() >= deadline) {
          if (at === 0 && succeeded === 0) throw new SourceError('bad-query', tooLarge('task'))
          console.error(`[antumi-zentao] task list budget reached after ${at} of ${ids.length} executions`)
          break
        }
        await Promise.all(ids.slice(at, at + EXECUTION_CONCURRENCY).map(visit))
        trimFound(state.found)
        if (budgetExceeded) {
          if (succeeded === 0) throw new SourceError('bad-query', tooLarge('task'))
          console.error(`[antumi-zentao] task list budget reached after ${at + Math.min(ids.length - at, EXECUTION_CONCURRENCY)} of ${ids.length} executions`)
          break
        }
      }
      if (succeeded === 0 && firstFailure !== undefined) throw firstFailure
      if (succeeded === 0 && ids.length > 0 && budgetExceeded) throw new SourceError('bad-query', tooLarge('task'))
      return [...state.found.values()].sort(compareIssues).slice(0, 200)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  private async collectPath(kind: ItemKind, path: string, settings: SourceSettings, owner: string | undefined, mine: boolean, status: string | null, state: ListState, deadline: number, signal: AbortSignal, stopAtLimit: boolean): Promise<void> {
    const collection = plural[kind]
    for (let page = 1; page <= 20; page++) {
      if (page > 1 && Date.now() > deadline) throw new SourceError('bad-query', tooLarge(kind))
      const params = new URLSearchParams({ page: String(page), limit: '100', order: 'id_desc', ...(status ? { status } : {}) })
      const data = parse(Page, await this.get(`${path}?${params}`, signal))
      const rows = data[collection]
      if (data.page !== page || !Array.isArray(rows)) throw new SourceError('request-failed', '禅道返回了无效的分页信息')
      const items = parse(z.array(Row), rows)
      const known = state.seen.size
      for (const row of items) {
        if (state.seen.has(row.id)) continue
        state.seen.add(row.id)
        if (deleted(row.deleted)) continue
        if (owner && !mine && account(row.assignedTo) !== owner) continue
        const issue = summary(kind, row, this.base)
        if (settings.state !== 'all' && issue.statusCategory === 'done') continue
        state.found.set(issue.key, issue)
      }
      if (page > 1 && state.seen.size === known) throw new SourceError('bad-query', tooLarge(kind))
      if (!items.length && data.total > 0) throw new SourceError('bad-query', tooLarge(kind))
      if ((stopAtLimit && state.found.size >= 200) || page * data.limit >= data.total) break
      if (page === 20) throw new SourceError('bad-query', tooLarge(kind))
    }
  }

  // GET /executions also covers classic sites without projects. Ask ZenTao for unfinished
  // executions when only active tasks are wanted, keep the local filter, and stop repeated pages.
  private async executionIds(signal: AbortSignal, deadline: number, state: string): Promise<string[]> {
    const ids: string[] = []
    const seen = new Set<string>()
    for (let page = 1; page <= 20; page++) {
      if (page > 1 && Date.now() > deadline) throw new SourceError('bad-query', tooLarge('task'))
      const params = new URLSearchParams({ page: String(page), limit: '100', status: state === 'all' ? 'all' : 'undone' })
      const data = parse(ExecutionPage, await this.get(`/executions?${params}`, signal))
      if (data.page !== page) throw new SourceError('request-failed', '禅道返回了无效的分页信息')
      let progressed = false
      for (const execution of data.executions) {
        if (seen.has(execution.id)) continue
        seen.add(execution.id)
        progressed = true
        if (deleted(execution.deleted)) continue
        if (state !== 'all' && inactiveExecution(execution.status)) continue
        ids.push(execution.id)
      }
      if (page > 1 && !progressed) throw new SourceError('bad-query', tooLarge('task'))
      if (!data.executions.length && data.total > 0) throw new SourceError('bad-query', tooLarge('task'))
      if (page * data.limit >= data.total) break
      if (page === 20) throw new SourceError('bad-query', tooLarge('task'))
    }
    return ids
  }

  async row(kind: ItemKind, id: string, signal: AbortSignal): Promise<ZentaoRow> {
    const row = parse(Row, await this.get(`/${plural[kind]}/${id}`, signal))
    if (row.id !== id) throw new SourceError('request-failed', '禅道返回的事项编号不匹配')
    return row
  }

  // Runs one of the item's actions (start, resolve, ...) and returns its status afterwards.
  // forbidden names the privilege ZenTao refused, so the user knows what to ask for.
  async act(kind: ItemKind, id: string, path: string, body: Record<string, unknown>, forbidden: string, signal: AbortSignal): Promise<string> {
    const reply = z.object({ id: Id, status: z.string().min(1) }).safeParse(await this.request(`/${plural[kind]}/${id}/${path}`, signal, { body, forbidden }))
    // Some actions answer with the raw record; read it back when the status is not plainly there.
    return reply.success && reply.data.id === id ? reply.data.status : (await this.row(kind, id, signal)).status
  }

  async issue(kind: ItemKind, id: string, signal: AbortSignal, options?: SourceFetchOptions): Promise<SourceIssueDetail> {
    const row = await this.row(kind, id, signal)
    const issue = summary(kind, row, this.base)
    const body = kind === 'bug' ? row.steps : kind === 'story' ? row.spec ?? row.desc : row.desc
    const actions = row.actions ? (Array.isArray(row.actions) ? row.actions : Object.values(row.actions)) : []
    const comments = actions.filter((action) => action.comment?.trim()).sort((a, b) => (time(a.date) ?? 0) - (time(b.date) ?? 0)).slice(-20)
    const found = this.imagesIn([body ?? '', row.verify ?? '', ...comments.map((action) => action.comment ?? '')])
    const wanted = found.slice(0, MAX_TASK_IMAGES)
    const outcomes = new Map<string, ImageOutcome>(found.map((image) => [image.key, 'skipped']))
    const deferred = options?.images === false
    if (deferred) for (const image of wanted) outcomes.set(image.key, 'deferred')
    const images = deferred ? [] : await this.download(wanted, outcomes, issue.key, signal)
    // Numbered as Antumi lists them, so 「图片 2」 in the text is the second one shown.
    const number = new Map(wanted.filter((image) => ['saved', 'deferred'].includes(outcomes.get(image.key) ?? '')).map((image, index) => [image.key, index + 1]))
    const text = (html: string) => htmlToMarkdown(html, (src) => {
      const image = zentaoImage(src, this.base)
      if (!image) return otherImage(src, this.base)
      const outcome = outcomes.get(image.key)
      if (outcome === 'saved' || outcome === 'deferred') return `（图片 ${number.get(image.key)}）`
      return outcome === 'failed' ? '（图片未能下载）' : '（图片太大或太多，没有下载）'
    })
    const markdown = [
      `# ${issue.key} ${issue.title}`, `状态：${issue.status}`, `指派给：${account(row.assignedTo)}`,
      text(body ?? ''),
      ...(row.verify ? ['## 验收标准', text(row.verify)] : []),
      ...(comments.length ? ['## 最近评论', ...comments.map((action) => `### ${account(action.actor)} · ${action.date ?? ''}\n\n${text(action.comment ?? '')}`)] : [])
    ].join('\n\n')
    const structured = this.commentsOf(row, issue.url)
    return {
      ...issue, markdown: markdown.slice(0, MAX_SNAPSHOT_LENGTH), images, ...(deferred ? { imagesDeferred: wanted.length } : {}),
      ...(structured ? { commentState: commentState(structured) } : {})
    }
  }

  // The site's images in some rich text, in reading order, each file once.
  private imagesIn(fields: readonly string[]): ZentaoImage[] {
    const found = new Map<string, ZentaoImage>()
    for (const src of fields.flatMap(imageSources)) {
      const image = zentaoImage(src, this.base)
      if (image && !found.has(image.key)) found.set(image.key, image)
    }
    return [...found.values()]
  }

  // One image that fails is reported in the text; the issue still comes in.
  private async download(wanted: readonly ZentaoImage[], outcomes: Map<string, ImageOutcome>, key: string, signal: AbortSignal) {
    const fetched = new Map<string, Uint8Array>()
    const budget = AbortSignal.any([signal, AbortSignal.timeout(IMAGES_BUDGET_MS)])
    for (const image of wanted) outcomes.set(image.key, 'failed')
    for (let at = 0; at < wanted.length && !budget.aborted; at += IMAGE_CONCURRENCY) {
      await Promise.all(wanted.slice(at, at + IMAGE_CONCURRENCY).map(async (image) => {
        try {
          fetched.set(image.key, await downloadZentaoImage(image.url, this.base, this.token, budget, this.fetchImpl))
        } catch (error) {
          signal.throwIfAborted()
          console.error(`[antumi-zentao] image ${image.key} of ${key} not fetched:`, error instanceof Error ? error.message : error)
        }
      }))
    }
    let size = 0
    const images: { name: string; bytes: Uint8Array }[] = []
    for (const image of wanted) {
      const bytes = fetched.get(image.key)
      if (!bytes) continue
      if (size + bytes.byteLength > MAX_SOURCE_IMAGE_BYTES) { outcomes.set(image.key, 'skipped'); continue }
      size += bytes.byteLength
      outcomes.set(image.key, 'saved')
      images.push({ name: imageName(`图片 ${images.length + 1}`, bytes), bytes })
    }
    return images
  }

  // A comment's images travel by id and are fetched only when the comment goes to an agent.
  private commentsOf(row: z.infer<typeof Row>, url: string): SourceComment[] | null {
    const actions = Array.isArray(row.actions) ? row.actions.map((action) => [action.id, action] as const) : Object.entries(row.actions ?? {})
    const comments: SourceComment[] = []
    for (const [identity, action] of actions) {
      if (!action.comment?.trim()) continue
      const id = action.id ?? identity ?? ''
      const images = this.imagesIn([action.comment]).slice(0, MAX_TASK_IMAGES)
      const number = new Map(images.map((image, index) => [image.key, index + 1]))
      const body = htmlToMarkdown(action.comment, (src) => {
        const image = zentaoImage(src, this.base)
        const at = image && number.get(image.key)
        return at ? `（图片 ${at}）` : image ? '（图片太大或太多，没有下载）' : otherImage(src, this.base)
      })
      const parsed = SourceComment.safeParse({ id, author: account(action.actor), createdAt: time(action.date), updatedAt: null,
        url, markdown: body.slice(0, 50_000), truncated: body.length > 50_000,
        ...(images.length ? { images: images.map((image, index) => ({ id: `${id}:${image.key}`, name: `图片 ${index + 1}` })) } : {}) })
      if (!parsed.success) return null
      comments.push(parsed.data)
    }
    return comments
  }

  // Re-reads the item so an id from Antumi only ever names an image a comment still shows.
  async commentImage(kind: ItemKind, id: string, imageId: string, signal: AbortSignal): Promise<{ name: string; bytes: Uint8Array }> {
    const match = /^([^:]{1,100}):((?:file|upload):.+)$/.exec(imageId)
    if (!match) throw new SourceError('not-found', '无效的禅道评论图片')
    const row = await this.row(kind, id, signal)
    const image = this.commentsOf(row, summary(kind, row, this.base).url)?.find((comment) => comment.id === match[1])?.images?.find((candidate) => candidate.id === imageId)
    const url = image ? imageUrl(match[2] ?? '', this.base) : null
    if (!image || !url) throw new SourceError('not-found', '禅道评论里已没有这张图片')
    const bytes = await downloadZentaoImage(url, this.base, this.token, signal, this.fetchImpl)
    return { name: imageName(image.name, bytes), bytes }
  }

  async commentChanges(kind: ItemKind, id: string, signal: AbortSignal, options: SourceCommentOptions): Promise<SourceCommentPage> {
    const row = await this.row(kind, id, signal)
    const comments = this.commentsOf(row, summary(kind, row, this.base).url)
    if (!comments) throw new SourceError('request-failed', '禅道没有返回稳定的评论标识，只能更新原文快照')
    return commentPage(comments, options)
  }

  private get(path: string, signal: AbortSignal): Promise<unknown> {
    return this.request(path, signal)
  }

  // A write is a POST with a JSON body; its 400 and 403 answers carry ZenTao's reason.
  private async request(path: string, signal: AbortSignal, write?: { body: Record<string, unknown>; forbidden: string }): Promise<unknown> {
    let response: Response
    try {
      response = await this.fetchImpl(`${this.base}${path}`, {
        ...(write ? { method: 'POST', body: JSON.stringify(write.body) } : {}),
        headers: { Token: this.token, Accept: 'application/json', ...(write ? { 'Content-Type': 'application/json' } : {}) }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
      })
    } catch {
      if (signal.aborted) {
        if (signal.reason instanceof SourceError) throw signal.reason
        throw new SourceError('request-failed', '插件调用已取消')
      }
      throw new SourceError('request-failed', '无法连接禅道，请检查 API 地址和网络')
    }
    if (write && response.status === 403) {
      await response.body?.cancel()
      throw new SourceError('forbidden', `禅道账号没有「${write.forbidden}」权限，请在禅道为账号开通，或换用有该权限的账号获取 Token 后重新登录`)
    }
    if (write && response.status === 400) {
      const reason = await readJson(response, 64 * 1024).then(reasonText, () => '')
      throw new SourceError('request-failed', `禅道拒绝了这次操作${reason}`)
    }
    if (!response.ok) {
      await response.body?.cancel()
      const code = response.status === 401 ? 'auth-failed' : response.status === 403 ? 'forbidden' : response.status === 404 ? 'not-found' : 'request-failed'
      throw new SourceError(code, code === 'forbidden' ? NO_ACCESS : `禅道请求失败（HTTP ${response.status}）`)
    }
    const data = await readJson(response, 5 * 1024 * 1024)
    const failure = z.object({ error: z.unknown().optional(), status: z.string().optional() }).passthrough().safeParse(data)
    if (failure.success && (failure.data.error || failure.data.status === 'fail')) {
      if (!write && failure.data.error === 'Access not allowed') throw new SourceError('forbidden', NO_ACCESS)
      throw new SourceError('request-failed', write ? `禅道拒绝了这次操作${reasonText(data)}` : '禅道未能完成请求，请检查账号权限和 API 地址')
    }
    return data
  }
}

async function readJson(response: Response, max: number): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel()
    throw new SourceError('response-too-large', '禅道返回内容过大')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new SourceError('request-failed', '禅道返回了空响应')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) { await reader.cancel(); throw new SourceError('response-too-large', '禅道返回内容过大') }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof SourceError) throw error
    throw new SourceError('request-failed', '读取禅道响应失败')
  } finally { reader.releaseLock() }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new SourceError('request-failed', '禅道没有返回 JSON，请确认 RESTful API v1 地址') }
}

// ZenTao's own words for a refused action (「总计消耗为0时不能完成任务」), short and without markup;
// never the whole body.
function reasonText(data: unknown): string {
  const texts: string[] = []
  const collect = (value: unknown, depth: number) => {
    if (typeof value === 'string') texts.push(value)
    else if (depth < 3 && value && typeof value === 'object') for (const item of Object.values(value)) collect(item, depth + 1)
  }
  const reply = z.object({ error: z.unknown().optional(), message: z.unknown().optional() }).safeParse(data)
  if (reply.success) collect(reply.data.error ?? reply.data.message, 0)
  const text = texts.join('；').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
  return text && text !== 'error' ? `：${text.slice(0, 200)}` : ''
}
