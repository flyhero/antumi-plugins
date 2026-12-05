import { SourceError, type SourceSettings } from '@antumi/plugin-sdk'

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

export function normalizeBaseUrl(value = 'https://cnb.cool'): string {
  const text = value.trim() || 'https://cnb.cool'
  try {
    if (/[\\\s?#]/.test(text) || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(text)) throw new Error()
    const url = new URL(text)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error()
    return url.href.replace(/\/+$/, '')
  } catch {
    throw new SourceError('invalid-settings', '请输入完整的 CNB 地址，不要包含凭据、查询参数或片段')
  }
}

export function siteSettings(values: SourceSettings): { baseUrl: string; apiBaseUrl: string } {
  const baseUrl = normalizeBaseUrl(values.baseUrl)
  const apiBaseUrl = values.apiBaseUrl?.trim()
    ? normalizeBaseUrl(values.apiBaseUrl)
    : baseUrl === 'https://cnb.cool' ? 'https://api.cnb.cool' : baseUrl
  return { baseUrl, apiBaseUrl }
}

export function repositoryPath(value: string, baseUrl = 'https://cnb.cool'): string {
  let path = value.trim()
  if (/^https?:\/\//i.test(path)) {
    let url: URL
    try { url = new URL(path) } catch { throw new SourceError('invalid-settings', '请输入有效的 CNB 仓库链接') }
    const base = new URL(normalizeBaseUrl(baseUrl))
    const prefix = base.pathname.replace(/\/$/, '')
    if (url.origin !== base.origin || !url.pathname.startsWith(`${prefix}/`) || url.username || url.password || url.search || url.hash) {
      throw new SourceError('invalid-settings', '仓库链接必须来自所配置的 CNB 站点，且不带凭据或查询参数')
    }
    path = url.pathname.slice(prefix.length)
  }
  path = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  const parts = path.split('/')
  if (parts.length < 2 || parts.some((part) => !SEGMENT.test(part)) || path.length > 140 || parts.includes('-')) {
    throw new SourceError('invalid-settings', '请填写 CNB 仓库路径，例如 group/repository')
  }
  return path
}

const QUERY_KEYS = new Set(['filter', 'state', 'priority', 'labels', 'labels_operator', 'keyword', 'authors', 'assignees', 'closers', 'updated_time_begin', 'updated_time_end', 'close_time_begin', 'close_time_end', 'created_time_begin', 'created_time_end'])

export function parseQuery(value = ''): URLSearchParams {
  if (value.length > 4000 || /[\r\n\0]/.test(value)) throw new SourceError('invalid-settings', 'CNB 筛选条件无效或过长')
  const params = new URLSearchParams(value.trim().replace(/^\?/, ''))
  const seen = new Set<string>()
  for (const [key, item] of params) {
    if (!QUERY_KEYS.has(key) || seen.has(key) || !item.trim() || /[\r\n\0]/.test(item)) {
      throw new SourceError('invalid-settings', '筛选条件包含不支持、重复或空的参数；分页和排序由插件管理')
    }
    seen.add(key)
  }
  if (params.has('filter') && !['assigned', 'created', 'all'].includes(params.get('filter') ?? '')) throw new SourceError('invalid-settings', 'filter 仅支持 assigned、created 或指定仓库的 all')
  if (params.has('state') && !['open', 'closed'].includes(params.get('state') ?? '')) throw new SourceError('invalid-settings', 'state 仅支持 open 或 closed')
  return params
}

export function normalizeSettings(values: SourceSettings): Record<string, string> {
  const site = siteSettings(values)
  const repository = values.repository?.trim() ? repositoryPath(values.repository, site.baseUrl) : ''
  const scope = values.scope ?? 'assigned'
  const state = values.state ?? 'open'
  const labels = (values.labels ?? '').split(',').map((label) => label.trim()).filter(Boolean).join(',')
  if (!['assigned', 'created', 'all'].includes(scope)) throw new SourceError('invalid-settings', '不支持的事项范围')
  if (!['open', 'closed'].includes(state)) throw new SourceError('invalid-settings', '不支持的 Issue 状态')
  const query = parseQuery(values.query)
  if ((query.get('filter') ?? scope) === 'all' && !repository) throw new SourceError('invalid-settings', '同步仓库内全部事项时，请先填写仓库')
  if (!repository && ['keyword', 'authors', 'assignees', 'closers'].some((key) => query.has(key))) throw new SourceError('invalid-settings', 'keyword、authors、assignees 和 closers 筛选需要指定仓库')
  if (repository && ['created_time_begin', 'created_time_end'].some((key) => query.has(key))) throw new SourceError('invalid-settings', '创建时间筛选仅支持跨仓库查询')
  // Preserve automatic API selection so changing the web site cannot retain its old default API.
  return { ...site, apiBaseUrl: values.apiBaseUrl?.trim() ? site.apiBaseUrl : '', repository, scope, state, labels, query: query.toString() }
}

export function parseKey(value: string): { repository: string; number: string } {
  const match = /^(.+)#([1-9][0-9]*)$/.exec(value.trim())
  if (!match || value.trim().length > 160) throw new SourceError('not-found', '请输入 CNB Issue 编号，例如 group/repository#123')
  try {
    return { repository: repositoryPath(match[1] ?? ''), number: match[2] ?? '' }
  } catch {
    throw new SourceError('not-found', '无效的 CNB Issue 编号')
  }
}

export function issuePath(repository: string, number?: string): string {
  return `/${repository.split('/').map(encodeURIComponent).join('/')}/-/issues${number ? `/${number}` : ''}`
}
