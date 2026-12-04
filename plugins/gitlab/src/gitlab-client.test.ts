import { describe, expect, it } from 'vitest'
import { GitLabClient } from './gitlab-client.js'
import { parseQuery } from './gitlab-settings.js'

type Route = (url: URL) => Response | undefined

function fakeFetch(route: Route): { fetch: typeof fetch; calls: { url: URL; headers: Headers; redirect: string | undefined }[] } {
  const calls: { url: URL; headers: Headers; redirect: string | undefined }[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    calls.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect })
    return route(url) ?? Response.json({ message: '404 Not Found' }, { status: 404 })
  }
  return { fetch: fetchImpl, calls }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })
const base = 'https://example.com/gitlab'
const row = (iid: number, overrides: Record<string, unknown> = {}) => ({
  id: 1000 + iid,
  iid,
  project_id: 7,
  title: `Work ${iid}`,
  description: `Body ${iid}`,
  state: 'opened',
  web_url: `${base}/group/sub/project/-/issues/${iid}`,
  updated_at: '2026-09-21T08:10:00Z',
  labels: ['priority::1', 'backend'],
  author: { id: 11, username: 'ann', name: 'Ann' },
  assignees: [],
  user_notes_count: 0,
  issue_type: 'issue',
  references: { short: `#${iid}`, relative: `#${iid}`, full: `group/sub/project#${iid}` },
  ...overrides
})
const note = (id: number, overrides: Record<string, unknown> = {}) => ({
  id, body: `Comment ${id}`, author: { id: 20 + id, username: `user-${id}` }, created_at: new Date(Date.UTC(2026, 8, 21, 8) + id * 60_000).toISOString(), updated_at: null, system: false, noteable_iid: 7, ...overrides
})

const signal = new AbortController().signal
const credentials = { token: 'secret' }
const assigned = parseQuery(undefined)
const paths = (calls: { url: URL }[]) => calls.map((call) => call.url.pathname)

describe('GitLabClient', () => {
  it('sends the token in PRIVATE-TOKEN, which every GitLab version takes, never following redirects', async () => {
    const { fetch, calls } = fakeFetch((url) => (url.pathname === '/gitlab/api/v4/user' ? json({ id: 1, username: 'qingfei' }) : undefined))
    expect(await new GitLabClient(base, credentials, fetch).myself(signal)).toMatchObject({ username: 'qingfei' })
    expect(calls[0]?.url.href).toBe('https://example.com/gitlab/api/v4/user')
    expect(calls[0]?.headers.get('private-token')).toBe('secret')
    expect(calls[0]?.headers.has('authorization')).toBe(false)
    expect(calls[0]?.redirect).toBe('manual')
  })

  it('tells the user to fix an address that redirects instead of following it', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status: 301, headers: { location: 'https://gitlab.example.com/api/v4/user' } }))
    await expect(new GitLabClient('http://gitlab.example.com', credentials, fetch).myself(signal)).rejects.toMatchObject({
      code: 'request-failed', message: expect.stringContaining('https://gitlab.example.com')
    })
    expect(calls).toHaveLength(1)
  })

  it('lists issues across projects newest first, two pages at most, keyed by full path', async () => {
    const first = Array.from({ length: 100 }, (_, index) => row(index + 1))
    const second = Array.from({ length: 100 }, (_, index) => row(index + 101))
    const { fetch, calls } = fakeFetch((url) => {
      if (url.pathname !== '/gitlab/api/v4/issues') return undefined
      return json(url.searchParams.get('page') === '1' ? first : second)
    })
    const found = await new GitLabClient(base, credentials, fetch).list(parseQuery('scope=all&labels=bug,priority::1&not[labels]=wontfix'), '', signal)
    expect(found).toHaveLength(200)
    expect(found[0]).toEqual({
      key: 'group/sub/project#1',
      title: 'Work 1',
      url: `${base}/group/sub/project/-/issues/1`,
      status: 'opened',
      statusCategory: 'todo',
      type: 'Issue',
      typeId: 'issue',
      scope: { id: 'group/sub/project', name: 'group/sub/project' },
      priority: 'priority::1',
      updatedAt: Date.parse('2026-09-21T08:10:00Z')
    })
    expect(calls.map((call) => call.url.searchParams.get('page'))).toEqual(['1', '2'])
    const query = calls[0]?.url.searchParams
    expect([...(query?.entries() ?? [])]).toEqual([
      ['scope', 'all'], ['labels', 'bug,priority::1'], ['not[labels]', 'wontfix'], ['order_by', 'updated_at'], ['sort', 'desc'], ['per_page', '100'], ['page', '1']
    ])
  })

  it('reads a project, else a group, when one is set', async () => {
    const project = fakeFetch((url) => (url.pathname.endsWith('/projects/team%2Fapp/issues') ? json([row(3)]) : undefined))
    expect(await new GitLabClient(base, credentials, project.fetch).list(assigned, 'team/app', signal)).toHaveLength(1)
    // The path stays encoded on the wire: proxies in front of GitLab must pass %2F through.
    expect(project.calls[0]?.url.href).toContain('/api/v4/projects/team%2Fapp/issues?')

    const group = fakeFetch((url) => (url.pathname.endsWith('/groups/team/issues') ? json([row(4), row(5)]) : undefined))
    expect(await new GitLabClient(base, credentials, group.fetch).list(assigned, 'team', signal)).toHaveLength(2)
    expect(paths(group.calls)).toEqual(['/gitlab/api/v4/projects/team/issues', '/gitlab/api/v4/groups/team/issues'])

    const neither = fakeFetch(() => undefined)
    await expect(new GitLabClient(base, credentials, neither.fetch).list(assigned, 'nowhere', signal)).rejects.toMatchObject({ code: 'bad-query', message: expect.stringContaining('nowhere') })
  })

  it('takes the project from the web address when GitLab sends no references, and skips what it cannot key', async () => {
    const rows = [
      row(1, { references: undefined, web_url: `${base}/a/b/-/work_items/1` }),
      row(2, { references: undefined, web_url: `${base}/legacy/project/issues/2` }),
      row(3, { references: undefined, web_url: 'https://elsewhere.example/a/b/-/issues/3' }),
      row(4, { references: { full: '_odd/project#4' } }),
      row(5, { issue_type: 'incident' }),
      row(6, { issue_type: undefined, labels: undefined, state: 'closed' })
    ]
    const { fetch } = fakeFetch(() => json(rows))
    const found = await new GitLabClient(base, credentials, fetch).list(assigned, '', signal)
    expect(found.map((issue) => [issue.key, issue.type, issue.typeId, issue.statusCategory])).toEqual([
      ['a/b#1', 'Issue', 'issue', 'todo'], ['legacy/project#2', 'Issue', 'issue', 'todo'],
      ['group/sub/project#5', 'Incident', 'incident', 'todo'], ['group/sub/project#6', 'Issue', 'issue', 'done']
    ])
  })

  it('reports a filter GitLab refuses as a bad query', async () => {
    const { fetch } = fakeFetch(() => json({ error: 'state does not have a valid value' }, 400))
    await expect(new GitLabClient(base, credentials, fetch).list(assigned, '', signal)).rejects.toMatchObject({ code: 'bad-query', message: 'state does not have a valid value' })
    const invalid = fakeFetch(() => json({ message: { labels: ['is invalid'] } }, 400))
    await expect(new GitLabClient(base, credentials, invalid.fetch).list(assigned, '', signal)).rejects.toMatchObject({ code: 'bad-query', message: '{"labels":["is invalid"]}' })
  })

  it('fetches detail with the latest comments, skipping system notes, oldest first', async () => {
    const notes = Array.from({ length: 130 }, (_, index) => note(130 - index, { system: index % 5 === 0 }))
    const { fetch, calls } = fakeFetch((url) => {
      if (url.pathname.endsWith('/projects/group%2Fsub%2Fproject/issues/7/notes')) {
        const page = Number(url.searchParams.get('page'))
        return json(notes.slice((page - 1) * 100, page * 100))
      }
      if (url.pathname.endsWith('/projects/group%2Fsub%2Fproject/issues/7')) {
        return json(row(7, { user_notes_count: 104, assignees: [{ id: 1, username: 'qingfei' }, { id: 2, username: 'bob' }] }))
      }
      return undefined
    })
    const issue = await new GitLabClient(base, credentials, fetch).issue('group/sub/project#7', signal)
    expect(issue).toMatchObject({ key: 'group/sub/project#7', project: 'group/sub/project', author: 'ann', assigneeNames: ['qingfei', 'bob'], commentTotal: 104 })
    expect(issue.labels).toEqual(['priority::1', 'backend'])
    expect(issue.comments).toHaveLength(20)
    expect(issue.comments.at(-1)?.body).toBe('Comment 129')
    expect(issue.comments.every((comment, index, all) => index === 0 || (comment.created ?? 0) >= (all[index - 1]?.created ?? 0))).toBe(true)
    const noteCalls = calls.filter((call) => call.url.pathname.endsWith('/notes'))
    expect(noteCalls.map((call) => [call.url.searchParams.get('sort'), call.url.searchParams.get('order_by'), call.url.searchParams.get('page')])).toEqual([['desc', 'created_at', '1']])
  })

  it('accepts a key in another case but refuses an answer for a different issue', async () => {
    const { fetch } = fakeFetch((url) => (url.pathname.endsWith('/notes') ? json([]) : json(row(7))))
    const client = new GitLabClient(base, credentials, fetch)
    expect((await client.issue('Group/Sub/Project#7', signal)).key).toBe('Group/Sub/Project#7')
    await expect(client.issue('other/project#7', signal)).rejects.toMatchObject({ code: 'request-failed' })
    await expect(client.issue('group/sub/project#8', signal)).rejects.toMatchObject({ code: 'request-failed' })
  })

  it('maps GitLab failures and rejects malformed keys and replies', async () => {
    const cases = [
      [json({ message: '401 Unauthorized' }, 401), 'auth-failed', '401 Unauthorized'],
      [json({ message: '403 Forbidden' }, 403), 'forbidden', '403 Forbidden'],
      [json({ message: '404 Project Not Found' }, 404), 'not-found', '404 Project Not Found'],
      [json({ message: 'Retry later' }, 429, { 'retry-after': '60' }), 'request-failed', 'GitLab 请求过于频繁，请稍后重试'],
      [new Response('<html>bad gateway</html>', { status: 502 }), 'request-failed', 'GitLab answered 502']
    ] as const
    for (const [response, code, message] of cases) {
      const { fetch } = fakeFetch(() => response)
      await expect(new GitLabClient(base, credentials, fetch).myself(signal)).rejects.toMatchObject({ code, message })
    }
    const malformed = fakeFetch(() => json({ name: 'missing username' }))
    await expect(new GitLabClient(base, credentials, malformed.fetch).myself(signal)).rejects.toMatchObject({ code: 'request-failed' })
    for (const key of ['../admin#1', 'group/../admin#1', 'project#1', 'group/project#0', 'group/project', `${'a/'.repeat(80)}b#1`]) {
      await expect(new GitLabClient(base, credentials, malformed.fetch).issue(key, signal)).rejects.toMatchObject({ code: 'not-found' })
    }
  })

  it('refuses a reply larger than its buffer limit', async () => {
    const huge = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024).fill(32))
      }
    })
    const { fetch } = fakeFetch(() => new Response(huge, { status: 200 }))
    await expect(new GitLabClient(base, credentials, fetch).list(assigned, '', signal)).rejects.toMatchObject({ code: 'response-too-large' })
  })
})
