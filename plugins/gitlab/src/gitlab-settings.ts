import { SourceError } from './source-error.js'

export const DEFAULT_GITLAB_BASE = 'https://gitlab.com'
export const DEFAULT_GITLAB_QUERY = 'scope=assigned_to_me&state=opened'

// A namespace or project path: GitLab allows letters, digits, `_`, `-` and `.` in each part. The
// first character must also start a source key, so a leading `_` or `.` is refused.
const SEGMENT = /^[A-Za-z0-9_.-]+$/
export const GITLAB_PATH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)+$/

// Issue list parameters passed through as written. Ordering and paging are the plugin's own.
const FILTERS = new Set([
  'scope', 'state', 'labels', 'milestone', 'milestone_id', 'iteration_id', 'iteration_title', 'assignee_id', 'assignee_username',
  'author_id', 'author_username', 'my_reaction_emoji', 'search', 'in', 'issue_type', 'confidential', 'weight', 'epic_id',
  'health_status', 'due_date', 'created_after', 'created_before', 'updated_after', 'updated_before', 'non_archived'
])
const NEGATABLE = new Set(['labels', 'milestone', 'milestone_id', 'iteration_id', 'iteration_title', 'assignee_id', 'assignee_username', 'author_id', 'author_username', 'my_reaction_emoji', 'weight', 'issue_type', 'health_status'])
const VALUES: Record<string, readonly string[]> = {
  scope: ['assigned_to_me', 'created_by_me', 'all'],
  state: ['opened', 'closed', 'all']
}

// scheme://host[:port][/subpath] with no trailing slash: what every request and image is pinned to.
export function normalizeBaseUrl(value: string | undefined): string {
  const raw = value?.trim() || DEFAULT_GITLAB_BASE
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    throw new SourceError('invalid-settings', '请填写 GitLab 地址，例如 https://gitlab.com 或 https://gitlab.example.com')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SourceError('invalid-settings', 'GitLab 地址只支持 https:// 或 http://')
  if (url.username || url.password) throw new SourceError('invalid-settings', 'GitLab 地址里不能带账号或密码，Token 在登录时填写')
  if (url.search || url.hash || raw.endsWith('?') || raw.endsWith('#')) throw new SourceError('invalid-settings', 'GitLab 地址不能带 ? 或 # 后面的部分，只填实例地址')
  // A pasted API address works too.
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api\/v4$/i, '')
  return `${url.protocol}//${url.host}${path}`
}

// Optional project or group the inbox reads from; empty means every project the token sees.
export function normalizeProjectPath(value: string | undefined, base: string): string {
  let path = value?.trim() ?? ''
  if (path.toLowerCase().startsWith(`${base.toLowerCase()}/`)) path = path.slice(base.length)
  path = path.replace(/^\/+|\/+$/g, '')
  if (!path) return ''
  const parts = path.split('/')
  if (!/^[A-Za-z0-9]/.test(path) || parts.some((part) => !SEGMENT.test(part) || part === '.' || part === '..')) {
    throw new SourceError('invalid-settings', '项目或群组请填写 GitLab 上的路径，例如 my-group 或 my-group/my-project')
  }
  return parts.join('/')
}

// Escapes are decoded where they are valid; a bare `%` stays as typed.
function decode(value: string): string {
  return value.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run)
    } catch {
      return run
    }
  })
}

export type GitLabFilter = [name: string, value: string][]

// The filter is GitLab's own issue list parameters, one per `&` or line.
export function parseQuery(value: string | undefined): GitLabFilter {
  const text = value?.trim().replace(/^\?/, '') || DEFAULT_GITLAB_QUERY
  const filter: GitLabFilter = []
  for (const part of text.split(/[&\n]/)) {
    const pair = part.trim()
    if (!pair) continue
    const at = pair.indexOf('=')
    const name = decode(at < 0 ? pair : pair.slice(0, at)).trim()
    const parameter = /^not\[([a-z_]+)\]$/.exec(name)?.[1]
    const known = parameter ? NEGATABLE.has(parameter) : FILTERS.has(name.replace(/\[\]$/, ''))
    if (!known) throw new SourceError('invalid-settings', `不支持的筛选参数「${name}」。可用 scope、state、labels、milestone、assignee_username、author_username、search、issue_type 等 GitLab Issues API 参数；排序和分页由 Antumi 决定`)
    const entry = at < 0 ? '' : decode(pair.slice(at + 1)).trim()
    const allowed = VALUES[name]
    if (allowed && !allowed.includes(entry)) throw new SourceError('invalid-settings', `筛选参数 ${name} 只能是 ${allowed.join('、')}`)
    filter.push([name, entry])
  }
  return filter.length ? filter : parseQuery(DEFAULT_GITLAB_QUERY)
}

// Values stay readable; only what would split them again is escaped.
export const formatQuery = (filter: GitLabFilter) => filter.map(([name, value]) => `${name}=${value.replace(/%/g, '%25').replace(/&/g, '%26')}`).join('&')
