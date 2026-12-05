import { z } from 'zod'
import { commentPage, commentState, MAX_ISSUE_TITLE_LENGTH, MAX_SNAPSHOT_LENGTH, MAX_WRITEBACK_COMMENT, SourceError, type SourceComment, type SourceCommentOptions, type SourceCommentPage, type SourceCommentResult, type SourceIssue, type SourceIssueDetail, type SourceSettings, type SourceStatusResult, type SourceTransitions, type SourceUser } from '@antumi/plugin-sdk'
import { issuePath, normalizeSettings, parseKey, repositoryPath, siteSettings } from './cnb-settings.js'
import { Comment, person, structuredComment, User } from './cnb-comments.js'

const MAX_BYTES = 5 * 1024 * 1024
const PAGE_SIZE = 100
const LIST_LIMIT = 200
const COMMENT_LIMIT = 20
const NumberValue = z.union([z.string().regex(/^[1-9][0-9]*$/), z.number().int().positive().safe().transform(String)])
const Issue = z.object({
  number: NumberValue, title: z.string(), state: z.string(),
  body: z.string().nullish(), priority: z.string().nullish(), updated_at: z.string().nullish(),
  author: User.nullish(), assignees: z.array(User).nullish(),
  labels: z.array(z.object({ name: z.string() })).nullish(),
  repo: z.object({ path: z.string() }).optional()
})

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new SourceError('request-failed', 'CNB 返回了无法识别的数据')
  return result.data
}

function issue(row: z.infer<typeof Issue>, repository: string, baseUrl: string): SourceIssue {
  const updated = row.updated_at ? Date.parse(row.updated_at) : Number.NaN
  return {
    key: `${repository}#${row.number}`, title: row.title.slice(0, MAX_ISSUE_TITLE_LENGTH),
    url: `${baseUrl}${issuePath(repository, row.number)}`,
    status: row.state, statusCategory: row.state === 'open' ? 'todo' : row.state === 'closed' ? 'done' : 'unknown',
    type: 'Issue', priority: row.priority || null, updatedAt: Number.isFinite(updated) ? updated : null
  }
}

function markdownText(value: string): string {
  return value.replace(/[\\`*_{}\[\]()<>#!|]/g, '\\$&').replace(/[\r\n]+/g, ' ')
}

export class CnbClient {
  private readonly site: { baseUrl: string; apiBaseUrl: string }

  constructor(private readonly token: string, private readonly request: typeof globalThis.fetch = globalThis.fetch, settings: SourceSettings = {}) {
    this.site = siteSettings(settings)
  }

  async get<T>(path: string, params: URLSearchParams, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
    return this.send('GET', path, params, schema, signal)
  }

  private async send<T>(method: 'GET' | 'PATCH' | 'POST', path: string, params: URLSearchParams, schema: z.ZodType<T>, signal: AbortSignal, body?: unknown): Promise<T> {
    signal.throwIfAborted()
    const timeout = AbortSignal.timeout(15_000)
    const combined = AbortSignal.any([signal, timeout])
    try {
      if (!path.startsWith('/') || path.startsWith('//') || /[?\\#]/.test(path)) throw new SourceError('request-failed', '无效的 CNB API 路径')
      const url = new URL(`${this.site.apiBaseUrl}${path}`)
      url.search = params.toString()
      const response = await this.request(url, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.cnb.api+json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: combined, redirect: 'error'
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401) throw new SourceError('auth-failed', 'CNB Token 无效或已过期，请重新登录')
        if (response.status === 403) throw new SourceError('forbidden', 'CNB Token 或仓库角色缺少所需权限；回写需要 repo-issue:rw 或 repo-notes:rw')
        if (response.status === 404) throw new SourceError('not-found', 'CNB 仓库或 Issue 不存在，或当前账号无权查看')
        if (response.status === 429) throw new SourceError('request-failed', 'CNB 请求过于频繁，请稍后重试')
        throw new SourceError('request-failed', `CNB 请求失败（HTTP ${response.status}）`)
      }
      if (Number(response.headers.get('content-length')) > MAX_BYTES) {
        await response.body?.cancel()
        throw new SourceError('response-too-large', 'CNB 响应超过 5 MiB 限制')
      }
      const reader = response.body?.getReader()
      const chunks: Uint8Array[] = []
      let length = 0
      if (reader) {
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            length += value.byteLength
            if (length > MAX_BYTES) throw new SourceError('response-too-large', 'CNB 响应超过 5 MiB 限制')
            chunks.push(value)
          }
        } finally {
          await reader.cancel().catch(() => {})
          reader.releaseLock()
        }
      }
      let decoded: unknown
      try { decoded = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
        throw new SourceError('request-failed', 'CNB 未返回有效的 JSON 数据')
      }
      return parse(schema, decoded)
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SourceError) throw error
      if (timeout.aborted) throw new SourceError('request-failed', 'CNB 请求超时，请稍后重试')
      throw new SourceError('request-failed', '无法连接 CNB，请检查网络后重试')
    }
  }

  myself(signal: AbortSignal): Promise<z.infer<typeof User>> {
    return this.get('/user', new URLSearchParams(), User, signal)
  }

  async list(values: SourceSettings, signal: AbortSignal): Promise<SourceIssue[]> {
    const settings = normalizeSettings({ ...values, ...this.site })
    const repository = settings.repository ?? ''
    const params = new URLSearchParams({ state: settings.state ?? 'open', order_by: '-updated_at', page_size: String(PAGE_SIZE) })
    if (settings.labels) { params.set('labels', settings.labels); params.set('labels_operator', 'contains_any') }
    const query = new URLSearchParams(settings.query)
    for (const [key, value] of query) params.set(key, value)
    const scope = params.get('filter') ?? settings.scope ?? 'assigned'
    params.delete('filter')
    if (!repository) params.set('filter', scope)
    else if (scope !== 'all' && !params.has('assignees') && !params.has('authors')) {
      const user = await this.myself(signal)
      params.set(scope === 'assigned' ? 'assignees' : 'authors', user.username)
    }
    const path = repository ? issuePath(repository) : '/user/issues'
    const result = new Map<string, SourceIssue>()
    for (let page = 1; page <= 10 && result.size < LIST_LIMIT; page++) {
      params.set('page', String(page))
      const rows = await this.get(path, params, z.array(Issue), signal)
      for (const row of rows) {
        let repo = repository
        if (!repo) {
          // No path at all means an API this plugin does not understand; one odd path must not hide the rest.
          if (!row.repo?.path) throw new SourceError('request-failed', 'CNB Issue 缺少有效的仓库路径')
          try { repo = repositoryPath(row.repo.path, this.site.baseUrl) } catch {
            console.error(`[antumi-cnb] issue ${row.number} skipped: invalid repository path`)
            continue
          }
        }
        const item = issue(row, repo, this.site.baseUrl)
        if (item.key.length > 160) throw new SourceError('request-failed', 'CNB Issue 编号超过宿主长度限制')
        result.set(item.key, item)
        if (result.size === LIST_LIMIT) break
      }
      if (rows.length < PAGE_SIZE) break
      if (page === 10 && result.size < LIST_LIMIT) throw new SourceError('request-failed', 'CNB 分页结果重复过多，请缩小筛选范围')
    }
    return [...result.values()]
  }

  async detail(key: string, signal: AbortSignal): Promise<SourceIssueDetail> {
    const { repository, number } = parseKey(key)
    const path = issuePath(repository, number)
    const row = await this.get(path, new URLSearchParams(), Issue, signal)
    if (row.number !== number) throw new SourceError('request-failed', 'CNB 返回的 Issue 编号与请求不一致')
    const item = issue(row, repository, this.site.baseUrl)
    const comments = await this.readComments(key, signal)
    const state = commentState(comments)
    const metadata = [
      `# ${markdownText(item.title)}`, '', `[${item.key}](${item.url})`, '',
      `- 状态：${markdownText(row.state)}`,
      ...(row.priority ? [`- 优先级：${markdownText(row.priority)}`] : []),
      ...(row.author ? [`- 创建者：${markdownText(row.author.nickname || row.author.username)}`] : []),
      ...(row.assignees?.length ? [`- 处理人：${row.assignees.map((user) => markdownText(user.nickname || user.username)).join('、')}`] : []),
      ...(row.labels?.length ? [`- 标签：${row.labels.map((label) => markdownText(label.name)).join('、')}`] : []),
      '', '## 正文', '', row.body || '（无正文）'
    ].join('\n')
    const discussion = state.comments.slice(-COMMENT_LIMIT).map((comment) => [
      `### ${markdownText(comment.author)} · ${new Date(comment.createdAt).toISOString()}`,
      '', comment.markdown
    ].join('\n')).join('\n\n')
    const markdown = metadata + (discussion ? `\n\n## 最近 ${state.comments.length} 条评论\n\n${discussion}` : '')
    const suffix = '\n\n（内容已截断，完整信息请查看 CNB 原事项。）'
    return { ...item, markdown: markdown.length > MAX_SNAPSHOT_LENGTH ? markdown.slice(0, MAX_SNAPSHOT_LENGTH - suffix.length) + suffix : markdown, commentState: state }
  }

  private async readComments(key: string, signal: AbortSignal, checkpoint?: number): Promise<SourceComment[]> {
    const { repository, number } = parseKey(key)
    const path = issuePath(repository, number)
    const url = `${this.site.baseUrl}${path}`
    const comments = new Map<string, SourceComment>()
    let newest: number | undefined
    for (let page = 1; page <= 100; page++) {
      const rows = await this.get(`${path}/comments`, new URLSearchParams({ sort: '-created', page: String(page), page_size: String(PAGE_SIZE) }), z.array(Comment), signal)
      const values = rows.map((row) => structuredComment(row, url))
      for (const value of values) comments.set(value.id, value)
      if (newest === undefined && values.length) newest = Math.max(...values.map((value) => value.createdAt))
      // Include every id sharing the newest second before establishing an import baseline.
      const boundary = checkpoint ?? newest
      if (rows.length < PAGE_SIZE || (boundary !== undefined && values.some((value) => value.createdAt < boundary))) return [...comments.values()]
    }
    throw new SourceError('response-too-large', 'CNB 评论超过同步上限，请缩小历史范围后重试')
  }

  async comments(key: string, signal: AbortSignal, options: SourceCommentOptions): Promise<SourceCommentPage> {
    try {
      return commentPage(await this.readComments(key, signal, options.checkpoint.createdAt), options)
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) throw new SourceError('request-failed', 'CNB 评论同步游标无效，请重新导入事项')
      throw error
    }
  }

  private async row(key: string, signal: AbortSignal) {
    const { repository, number } = parseKey(key)
    const path = issuePath(repository, number)
    const row = await this.get(path, new URLSearchParams(), Issue, signal)
    if (row.number !== number) throw new SourceError('request-failed', 'CNB 返回的 Issue 编号与请求不一致')
    return { row, path, repository, number }
  }

  async transitions(key: string, signal: AbortSignal): Promise<SourceTransitions> {
    const { row, repository } = await this.row(key, signal)
    const viewer = person(await this.myself(signal))
    const item = issue(row, repository, this.site.baseUrl)
    return {
      status: item.status, statusCategory: item.statusCategory, statusId: row.state,
      options: row.state === 'open' ? [{ id: 'closed', name: '关闭 Issue', category: 'done', toStatusId: 'closed' }]
        : row.state === 'closed' ? [{ id: 'open', name: '重新打开', category: 'todo', toStatusId: 'open' }] : [],
      viewer, ...(row.assignees ? { assignees: row.assignees.map(person) } : {}), reporter: row.author ? person(row.author) : null,
      type: { id: 'issue', name: 'Issue' }, scope: { id: repository, name: repository }
    }
  }

  async transition(key: string, id: string, signal: AbortSignal): Promise<SourceStatusResult> {
    if (!['open', 'closed'].includes(id)) throw new SourceError('request-failed', 'CNB 只支持关闭或重新打开 Issue')
    const { row, path, number } = await this.row(key, signal)
    if (!['open', 'closed'].includes(row.state)) throw new SourceError('request-failed', 'CNB 返回未知状态，请在原事项确认后重试')
    if (row.state !== id) {
      const changed = await this.send('PATCH', path, new URLSearchParams(), Issue, signal, { state: id, state_reason: id === 'closed' ? 'completed' : 'reopened' })
      if (changed.number !== number || changed.state !== id) throw new SourceError('request-failed', 'CNB 未返回预期的状态，写入结果需在原事项确认')
    }
    return { status: id, statusCategory: id === 'closed' ? 'done' : 'todo' }
  }

  async comment(key: string, markdown: string, mentions: readonly SourceUser[], signal: AbortSignal): Promise<SourceCommentResult> {
    const names = [...new Set(mentions.map((user) => user.id))]
    if (names.some((name) => !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(name))) throw new SourceError('request-failed', 'CNB 提及需要有效的用户名')
    const body = (names.length ? `${names.map((name) => `@${name}`).join(' ')}\n\n` : '') + markdown
    if (!markdown.trim() || body.length > MAX_WRITEBACK_COMMENT) throw new SourceError('request-failed', 'CNB 评论为空或超过 20000 字符限制')
    const { path } = await this.row(key, signal)
    // CNB has no documented idempotency key. Never retry a POST automatically.
    const created = await this.send('POST', `${path}/comments`, new URLSearchParams(), z.object({ id: z.string().min(1).max(500) }), signal, { body })
    return { id: created.id, url: `${this.site.baseUrl}${path}` }
  }
}
