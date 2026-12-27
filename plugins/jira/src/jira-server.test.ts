import { describe, expect, it } from 'vitest'
import { SourceError, type LoginPrompt } from '@antumi/plugin-sdk'
import { normalizeSite, type JiraApi, type JiraCredentials } from './jira-client.js'
import { detectDeployment, JiraSiteClient } from './jira-deployment.js'
import { JiraServerClient } from './jira-server-client.js'
import { DEFAULT_JIRA_JQL, jiraProvider } from './jira-provider.js'

type Call = { url: URL; auth: string | null; redirect: RequestInit['redirect'] }

function fakeFetch(route: (url: URL) => Response | undefined): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    calls.push({ url, auth: new Headers(init?.headers).get('authorization'), redirect: init?.redirect })
    return route(url) ?? new Response('{"errorMessages":["no route"]}', { status: 404 })
  }
  return { fetch: fetchImpl, calls }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const site = 'http://192.168.1.10:8080'
const credentials = { site, email: 'zhangsan', token: 'pa:ss word' }
const basic = `Basic ${Buffer.from('zhangsan:pa:ss word').toString('base64')}`
const signal = new AbortController().signal
const person = (name: string, displayName: string) => ({
  self: `${site}/rest/api/2/user?username=${name}`, name, key: `JIRAUSER${name.length}`, emailAddress: `${name}@example.com`, displayName, active: true, timeZone: 'Asia/Shanghai'
})

// The shape of a real Jira Server 8.13 reply (/rest/api/2/search, with explicit fields), its values
// invented; the custom fields are noise the client must ignore.
function serverIssue(key: string, extra: Record<string, unknown> = {}) {
  return {
    expand: 'operations,versionedRepresentations,editmeta,changelog,renderedFields',
    id: '10423',
    self: `${site}/rest/api/2/issue/10423`,
    key,
    fields: {
      customfield_13100: { self: `${site}/rest/api/2/customFieldOption/1`, value: '一期', id: '1', disabled: false },
      customfield_10110: null,
      customfield_10101: ['noise'],
      summary: `订单页 ${key} 金额显示错误`,
      status: { self: `${site}/rest/api/2/status/10204`, description: '', name: '编码中', id: '10204', statusCategory: { self: `${site}/rest/api/2/statuscategory/4`, id: 4, key: 'indeterminate', colorName: 'yellow', name: '处理中' } },
      priority: { self: `${site}/rest/api/2/priority/3`, name: 'Medium', id: '3' },
      issuetype: { self: `${site}/rest/api/2/issuetype/10005`, id: '10005', description: '', name: '程序任务', subtask: false, avatarId: 10916 },
      project: { self: `${site}/rest/api/2/project/10200`, id: '10200', key: 'SHOP', name: '商城', projectTypeKey: 'software' },
      assignee: person('zhangsan', '张三'),
      reporter: person('lisi', '李四'),
      updated: '2026-12-10T10:20:30.000+0800',
      ...extra
    }
  }
}

describe('normalizeSite', () => {
  it('takes https anywhere and plain http only on loopback or an intranet IP, keeping the port', () => {
    expect(normalizeSite('https://jira.example.com/secure/Dashboard.jspa')).toBe('https://jira.example.com')
    expect(normalizeSite('https://jira.example.com:8443')).toBe('https://jira.example.com:8443')
    expect(normalizeSite('http://localhost:4010')).toBe('http://localhost:4010')
    expect(normalizeSite('http://127.0.0.1:4010')).toBe('http://127.0.0.1:4010')
    expect(normalizeSite('http://192.168.1.10:8080/browse/SHOP-1')).toBe(site)
    expect(normalizeSite('http://10.0.3.7')).toBe('http://10.0.3.7')
    expect(normalizeSite('http://172.16.0.5:8080')).toBe('http://172.16.0.5:8080')
    expect(normalizeSite('http://172.31.255.1')).toBe('http://172.31.255.1')
    expect(normalizeSite('http://169.254.10.1')).toBe('http://169.254.10.1')
    expect(normalizeSite('http://jira.example.com:8080/x', true)).toBe('http://jira.example.com:8080')
    expect(() => normalizeSite('ftp://jira.example.com', true)).toThrow(/https/)
    for (const refused of ['http://jira.example.com', 'http://8.8.8.8:8080', 'http://172.32.0.1', 'http://192.169.1.1', 'http://192.168.1.10.example.com', 'ftp://192.168.1.10']) {
      expect(() => normalizeSite(refused), refused).toThrow(/https/)
    }
  })
})

describe('detectDeployment', () => {
  const answering = (body: unknown, status = 200) => fakeFetch((url) => (url.pathname === '/rest/api/2/serverInfo' ? json(body, status) : undefined))

  it('tells a Server or Data Center from Cloud by serverInfo, asked without credentials', async () => {
    for (const [type, expected] of [['Server', 'server'], ['DataCenter', 'server'], ['Cloud', 'cloud']] as const) {
      const { fetch, calls } = answering({ baseUrl: site, version: '8.13.1', deploymentType: type })
      expect(await detectDeployment(site, signal, fetch)).toEqual({ deployment: expected, definite: true })
      expect(calls[0]?.auth).toBeNull()
      expect(calls[0]?.redirect).toBe('error')
    }
  })

  it('takes a failure or an odd reply for Cloud, and does not keep that guess', async () => {
    expect(await detectDeployment(site, signal, answering({}, 500).fetch)).toEqual({ deployment: 'cloud', definite: false })
    expect(await detectDeployment(site, signal, fakeFetch(() => new Response('<html>', { status: 200 })).fetch)).toEqual({ deployment: 'cloud', definite: false })
    expect(await detectDeployment(site, signal, (async () => { throw new TypeError('fetch failed') }) as typeof fetch)).toEqual({ deployment: 'cloud', definite: false })
  })

  it('does not ask an Atlassian host', async () => {
    const { fetch, calls } = answering({ deploymentType: 'Server' })
    expect(await detectDeployment('https://acme.atlassian.net', signal, fetch)).toEqual({ deployment: 'cloud', definite: true })
    expect(calls).toHaveLength(0)
  })

  it('routes a Server to the v2 API once detected, and Cloud to v3 as before', async () => {
    const server = fakeFetch((url) => {
      if (url.pathname === '/rest/api/2/serverInfo') return json({ deploymentType: 'Server' })
      if (url.pathname === '/rest/api/2/myself') return json({ name: 'zhangsan', key: 'JIRAUSER10100', displayName: '张三', emailAddress: 'zhangsan@example.com' })
      return undefined
    })
    const client = new JiraSiteClient(credentials, server.fetch)
    expect(await client.myself(signal)).toEqual({ displayName: '张三' })
    expect(await client.myself(signal)).toEqual({ displayName: '张三' })
    expect(await client.deployment(signal)).toBe('server')
    expect(server.calls.map((call) => call.url.pathname)).toEqual(['/rest/api/2/serverInfo', '/rest/api/2/myself', '/rest/api/2/myself'])
    // Read only for now: writeback says so instead of calling Jira.
    await expect(client.transitions('SHOP-1', signal)).rejects.toMatchObject({ code: 'request-failed', message: '这个 Jira 连接不支持回写。' })

    const cloud = fakeFetch((url) => (url.pathname === '/rest/api/3/myself' ? json({ displayName: 'Me' }) : undefined))
    const cloudClient = new JiraSiteClient({ site: 'https://acme.atlassian.net', email: 'me@acme.com', token: 't' }, cloud.fetch)
    expect(await cloudClient.myself(signal)).toEqual({ displayName: 'Me' })
    expect(cloud.calls.map((call) => call.url.pathname)).toEqual(['/rest/api/3/myself'])
  })

  it('asks again after a failed probe rather than staying on Cloud', async () => {
    let up = false
    const { fetch, calls } = fakeFetch((url) => {
      if (url.pathname === '/rest/api/2/serverInfo') return up ? json({ deploymentType: 'Server' }) : json({}, 503)
      if (url.pathname === '/rest/api/2/search') return json({ startAt: 0, maxResults: 100, total: 0, issues: [] })
      return undefined
    })
    const client = new JiraSiteClient(credentials, fetch)
    await expect(client.search('x', signal)).rejects.toBeInstanceOf(SourceError)
    up = true
    expect(await client.search('x', signal)).toEqual([])
    expect(calls.filter((call) => call.url.pathname === '/rest/api/2/serverInfo')).toHaveLength(2)
  })
})

describe('JiraServerClient', () => {
  it('signs every request with the username and password, and follows no redirect', async () => {
    const { fetch, calls } = fakeFetch((url) => (url.pathname === '/rest/api/2/myself' ? json({ name: 'zhangsan', displayName: '张三' }) : undefined))
    expect(await new JiraServerClient(credentials, fetch).myself(signal)).toEqual({ displayName: '张三' })
    expect(calls[0]?.auth).toBe(basic)
    expect(calls[0]?.redirect).toBe('error')
    expect(`${calls[0]?.url.origin}`).toBe(site)
  })

  it('maps a refused password to auth-failed and a CAPTCHA demand to a message saying what to do', async () => {
    const refused = fakeFetch(() => new Response('<html>Unauthorized</html>', { status: 401 }))
    await expect(new JiraServerClient(credentials, refused.fetch).myself(signal)).rejects.toMatchObject({ code: 'auth-failed' })
    const captcha = fakeFetch(() => new Response('', { status: 403, headers: { 'X-Authentication-Denied-Reason': `CAPTCHA_CHALLENGE; login-url=${site}/login.jsp` } }))
    await expect(new JiraServerClient(credentials, captcha.fetch).myself(signal)).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('验证码') })
  })

  it('pages search results by startAt, asks for explicit fields, and stops at total', async () => {
    const all = Array.from({ length: 130 }, (_, index) => serverIssue(`SHOP-${index + 1}`))
    const { fetch, calls } = fakeFetch((url) => {
      if (url.pathname !== '/rest/api/2/search') return undefined
      const startAt = Number(url.searchParams.get('startAt'))
      // This server caps a page at 50, below the 100 asked for.
      return json({ expand: 'names,schema', startAt, maxResults: 50, total: all.length, issues: all.slice(startAt, startAt + 50) })
    })
    const found = await new JiraServerClient(credentials, fetch).search('assignee = currentUser()', signal)
    expect(found).toHaveLength(130)
    expect(calls.map((call) => call.url.searchParams.get('startAt'))).toEqual(['0', '50', '100'])
    expect(calls[0]?.url.searchParams.get('fields')).toBe('summary,status,priority,issuetype,project,updated,assignee,reporter')
    expect(calls[0]?.url.searchParams.get('jql')).toBe('assignee = currentUser()')
    expect(found[0]).toEqual({
      key: 'SHOP-1',
      title: '订单页 SHOP-1 金额显示错误',
      assigneeNames: ['张三'], reporterName: '李四',
      url: `${site}/browse/SHOP-1`,
      status: '编码中',
      statusCategory: 'doing',
      type: '程序任务',
      priority: 'Medium',
      updatedAt: Date.parse('2026-12-10T10:20:30.000+0800'),
      typeId: '10005',
      scope: { id: 'SHOP', name: '商城' }
    })
  })

  it('stops at the inbox limit however many issues match', async () => {
    const { fetch, calls } = fakeFetch((url) => {
      const startAt = Number(url.searchParams.get('startAt'))
      return json({ startAt, maxResults: 100, total: 5000, issues: Array.from({ length: 100 }, (_, index) => serverIssue(`SHOP-${startAt + index + 1}`)) })
    })
    expect(await new JiraServerClient(credentials, fetch).search('x', signal)).toHaveLength(200)
    expect(calls).toHaveLength(2)
  })

  it('reads an issue: wiki description and comments as Markdown, attachments, newest comments', async () => {
    const attachment = (id: number, filename: string, mimeType: string, host = site) => ({
      self: `${site}/rest/api/2/attachment/${id}`, id: String(id), filename, author: person('lisi', '李四'), created: '2026-12-09T09:00:00.000+0800', size: 2048, mimeType, content: `${host}/secure/attachment/${id}/${filename}`
    })
    const { fetch, calls } = fakeFetch((url) => {
      if (url.pathname === '/rest/api/2/issue/SHOP-7') {
        return json(serverIssue('SHOP-7', {
          description: 'h2. 复现步骤\n# 打开订单页\n# 看 *合计*\n\n!shot.png|thumbnail!\n见 [^spec.pdf]',
          attachment: [attachment(10001, 'shot.png', 'image/png'), attachment(10002, 'spec.pdf', 'application/pdf')]
        }))
      }
      if (url.pathname === '/rest/api/2/issue/SHOP-7/comment') {
        return json({
          startAt: 0, maxResults: 20, total: 23,
          comments: [
            { self: `${site}/rest/api/2/issue/10423/comment/2`, id: '10301', author: person('lisi', '李四'), body: '[~zhangsan] 看下 {{total}}', updateAuthor: person('lisi', '李四'), created: '2026-12-10T09:00:00.000+0800', updated: '2026-12-10T09:00:00.000+0800' },
            { self: `${site}/rest/api/2/issue/10423/comment/1`, id: '10300', author: person('zhangsan', '张三'), body: '已定位，见 !shot.png!', updateAuthor: person('zhangsan', '张三'), created: '2026-12-09T18:00:00.000+0800', updated: '2026-12-09T18:00:00.000+0800' }
          ]
        })
      }
      return undefined
    })
    const detail = await new JiraServerClient(credentials, fetch).issue('SHOP-7', signal)
    expect(calls[0]?.url.searchParams.get('fields')).toBe('summary,status,priority,issuetype,project,updated,assignee,reporter,description,attachment')
    const commentCall = calls.find((call) => call.url.pathname.endsWith('/comment'))
    expect(commentCall?.url.searchParams.get('orderBy')).toBe('-created')
    expect(commentCall?.url.searchParams.get('maxResults')).toBe('20')
    expect(detail.description).toBe('## 复现步骤\n\n1. 打开订单页\n2. 看 **合计**\n\n（图片：shot.png）\n见 （附件：spec.pdf）')
    expect(detail.attachments).toEqual([
      { id: '10001', filename: 'shot.png', mimeType: 'image/png', size: 2048 },
      { id: '10002', filename: 'spec.pdf', mimeType: 'application/pdf', size: 2048 }
    ])
    expect(detail.comments).toEqual([
      { author: '张三', created: Date.parse('2026-12-09T18:00:00.000+0800'), body: '已定位，见 （图片：shot.png）' },
      { author: '李四', created: Date.parse('2026-12-10T09:00:00.000+0800'), body: '@zhangsan 看下 `total`' }
    ])
    expect(detail.commentTotal).toBe(23)
    const pictured = detail.commentState?.comments.find((comment) => comment.id === '10300')
    expect(pictured).toMatchObject({ author: '张三', images: [{ id: '10001', name: 'shot.png' }], url: `${site}/browse/SHOP-7?focusedCommentId=10300` })
    // A Server user has no accountId: no author id, and no bot flag.
    expect(pictured).not.toHaveProperty('authorId')
    expect(pictured).not.toHaveProperty('bot')
  })

  it('asks for the last page when the server answers oldest first', async () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({ id: String(index), author: person('lisi', '李四'), body: `c${index}`, created: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString() }))
    const { fetch, calls } = fakeFetch((url) => {
      if (url.pathname === '/rest/api/2/issue/SHOP-8') return json(serverIssue('SHOP-8', { description: null, attachment: [] }))
      const startAt = Number(url.searchParams.get('startAt'))
      return json({ startAt, maxResults: 20, total: rows.length, comments: rows.slice(startAt, startAt + 20) })
    })
    const detail = await new JiraServerClient(credentials, fetch).issue('SHOP-8', signal)
    expect(calls.filter((call) => call.url.pathname.endsWith('/comment')).map((call) => call.url.searchParams.get('startAt'))).toEqual(['0', '10'])
    expect(detail.comments.map((comment) => comment.body)).toEqual(rows.slice(10).map((row) => row.body))
  })

  it('syncs comments by page, fetching attachments only for a comment that embeds a file', async () => {
    const rows = Array.from({ length: 105 }, (_, index) => ({ id: String(1000 + index), author: person('lisi', '李四'), body: index === 3 ? '截图 !err.png!' : `*第 ${index} 条*`, created: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString(), updated: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString() })).reverse()
    const { fetch, calls } = fakeFetch((url) => {
      if (url.pathname === '/rest/api/2/issue/SHOP-9/comment') {
        const startAt = Number(url.searchParams.get('startAt'))
        return json({ startAt, maxResults: 100, total: rows.length, comments: rows.slice(startAt, startAt + 100) })
      }
      if (url.pathname === '/rest/api/2/issue/SHOP-9') return json({ fields: { attachment: [{ id: '10009', filename: 'err.png', mimeType: 'image/png', size: 10, content: `${site}/secure/attachment/10009/err.png` }] } })
      return undefined
    })
    const client = new JiraServerClient(credentials, fetch)
    const page = await client.commentChanges('SHOP-9', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    expect(calls.map((call) => `${call.url.pathname}?${call.url.searchParams.get('startAt') ?? call.url.searchParams.get('fields')}`)).toEqual([
      '/rest/api/2/issue/SHOP-9/comment?0', '/rest/api/2/issue/SHOP-9/comment?100', '/rest/api/2/issue/SHOP-9?attachment'
    ])
    const all = [...page.comments]
    expect(all.find((comment) => comment.id === '1000')?.markdown).toBe('**第 0 条**')
    expect(all.find((comment) => comment.id === '1003')).toMatchObject({ markdown: '截图 （图片：err.png）', images: [{ id: '10009', name: 'err.png' }] })
    // The comment's image downloads from the address the listing gave, on the site.
    await expect(client.download('10009', 16, signal)).rejects.toMatchObject({ code: 'not-found' })
    expect(calls.at(-1)?.url.pathname).toBe('/secure/attachment/10009/err.png')
    await expect(client.commentChanges('../x', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })).rejects.toMatchObject({ code: 'not-found' })
  })

  it('downloads an attachment only from the configured site, with the password, within the limit', async () => {
    const { fetch, calls } = fakeFetch((url) => {
      if (url.pathname === '/rest/api/2/attachment/10001') return json({ id: '10001', filename: 'a.png', content: `${site}/secure/attachment/10001/a.png` })
      if (url.pathname === '/rest/api/2/attachment/10002') return json({ id: '10002', filename: 'b.png', content: 'http://jira.elsewhere.example/secure/attachment/10002/b.png' })
      if (url.pathname === '/rest/api/2/attachment/10003') return json({ id: '10003', filename: 'c.png', content: `${site}/secure/attachment/10003/c.png` })
      if (url.pathname === '/secure/attachment/10001/a.png') return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
      if (url.pathname === '/secure/attachment/10003/c.png') return new Response(new Uint8Array(64), { status: 200, headers: { 'content-length': '4' } })
      return undefined
    })
    const client = new JiraServerClient(credentials, fetch)
    expect([...(await client.download('10001', 16, signal))]).toEqual([1, 2, 3])
    expect(calls[1]?.auth).toBe(basic)
    expect(calls[1]?.redirect).toBe('error')
    await expect(client.download('10002', 16, signal)).rejects.toMatchObject({ code: 'request-failed', message: expect.stringContaining('jira.elsewhere.example') })
    expect(calls.some((call) => call.url.host === 'jira.elsewhere.example')).toBe(false)
    await expect(client.download('10003', 16, signal)).rejects.toMatchObject({ code: 'response-too-large' })
    const before = calls.length
    await expect(client.download('../../myself', 16, signal)).rejects.toMatchObject({ code: 'request-failed' })
    expect(calls).toHaveLength(before)
  })
})

describe('jiraProvider on a Server', () => {
  function serverApi(seen: JiraCredentials[]): (credentials: JiraCredentials) => JiraApi {
    return (credentials) => ({
      deployment: async () => 'server',
      myself: async () => {
        seen.push(credentials)
        if (credentials.token !== 'right') throw new SourceError('auth-failed', 'Jira answered 401')
        return { displayName: '张三' }
      },
      search: async () => [],
      issue: async () => { throw new Error('not used') },
      download: async () => { throw new Error('not used') }
    })
  }

  it('asks for a username and password, with no token link, and stores them as before', async () => {
    const seen: JiraCredentials[] = []
    const prompts: LoginPrompt[] = []
    const answers = ['zhangsan', 'wrong', 'zhangsan', 'right']
    const provider = jiraProvider(serverApi(seen))
    const result = await provider.login({ prompt: async (prompt) => (prompts.push(prompt), answers.shift() ?? ''), notify: () => {} }, { site, jql: DEFAULT_JIRA_JQL }, signal)
    expect(result).toEqual({ credential: { kind: 'basic', payload: { email: 'zhangsan', token: 'right' } }, account: '张三' })
    expect(prompts[0]).toMatchObject({ kind: 'text', label: '用户名', translations: { en: { label: 'Username' } } })
    expect(prompts[0]).not.toHaveProperty('placeholder')
    expect(prompts[1]).toMatchObject({ kind: 'secret', label: '密码', translations: { en: { label: 'Password' } } })
    expect(prompts[1]).not.toHaveProperty('link')
    expect(prompts[2]).toMatchObject({ defaultValue: 'zhangsan', error: '用户名或密码不对，请重新输入', translations: { en: { error: 'Username or password is invalid. Try again' } } })
  })

  it('keeps the Cloud prompts for a Cloud site', async () => {
    const prompts: LoginPrompt[] = []
    const provider = jiraProvider(() => ({ deployment: async () => 'cloud', myself: async () => ({ displayName: 'Me' }), search: async () => [], issue: async () => { throw new Error('not used') }, download: async () => { throw new Error('not used') } }))
    await provider.login({ prompt: async (prompt) => (prompts.push(prompt), 'x'), notify: () => {} }, { site: 'https://acme.atlassian.net', jql: DEFAULT_JIRA_JQL }, signal)
    expect(prompts[0]).toMatchObject({ label: '登录邮箱', placeholder: 'you@company.com' })
    expect(prompts[1]).toMatchObject({ label: 'API token', link: { url: 'https://id.atlassian.com/manage-profile/security/api-tokens' } })
    expect(prompts[1]?.translations?.en).not.toHaveProperty('label')
  })

  it('imports an issue as a Markdown snapshot with its images, and refuses writeback', async () => {
    const { fetch } = fakeFetch((url) => {
      if (url.pathname === '/rest/api/2/serverInfo') return json({ deploymentType: 'Server', version: '8.13.1' })
      if (url.pathname === '/rest/api/2/issue/SHOP-7') {
        return json(serverIssue('SHOP-7', { description: 'h3. 现象\n合计少了 *运费*\n!shot.png!', attachment: [{ id: '10001', filename: 'shot.png', mimeType: 'image/png', size: 3, content: `${site}/secure/attachment/10001/shot.png` }] }))
      }
      if (url.pathname === '/rest/api/2/issue/SHOP-7/comment') return json({ startAt: 0, maxResults: 20, total: 1, comments: [{ id: '1', author: person('lisi', '李四'), body: '* 复现了\n* 在查', created: '2026-12-10T09:00:00.000+0800' }] })
      if (url.pathname === '/secure/attachment/10001/shot.png') return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
      return undefined
    })
    const provider = jiraProvider((c) => new JiraSiteClient(c, fetch))
    const credential = { kind: 'basic' as const, payload: { email: 'zhangsan', token: 'pa:ss word' } }
    const detail = await provider.fetch({ site, jql: DEFAULT_JIRA_JQL }, credential, 'SHOP-7', signal)
    expect(detail.markdown).toContain('### 现象\n\n合计少了 **运费**\n（图片：shot.png）')
    expect(detail.markdown).toContain('- shot.png（1 KB，图片见下方）')
    expect(detail.markdown).toContain('**李四**')
    expect(detail.markdown).toContain('- 复现了\n- 在查')
    expect((detail.images ?? []).map((image) => [image.name, [...image.bytes]])).toEqual([['shot.png', [1, 2, 3]]])
    await expect(provider.transitions!({ site, jql: DEFAULT_JIRA_JQL }, credential, 'SHOP-7', signal)).rejects.toMatchObject({ message: '这个 Jira 连接不支持回写。' })
  })

  it('accepts an intranet http site in settings', () => {
    const provider = jiraProvider(serverApi([]))
    expect(provider.normalizeSettings({ site: ' http://192.168.1.10:8080/ ', jql: '' })).toEqual({ site, http: 'private', jql: DEFAULT_JIRA_JQL })
  })

  it('takes any http site only when the user chose to', () => {
    const provider = jiraProvider(serverApi([]))
    expect(() => provider.normalizeSettings({ site: 'http://jira.corp.example:8080' })).toThrow(/连接安全/)
    expect(() => provider.normalizeSettings({ site: 'http://jira.corp.example:8080', http: 'private' })).toThrow(SourceError)
    expect(provider.normalizeSettings({ site: 'http://jira.corp.example:8080/', http: 'any' })).toEqual({ site: 'http://jira.corp.example:8080', http: 'any', jql: DEFAULT_JIRA_JQL })
    // Saved settings come back unchanged, as the host requires of an update: the default is kept, and an odd value falls back to it.
    const saved = { site, http: 'private', jql: DEFAULT_JIRA_JQL }
    expect(provider.normalizeSettings(saved)).toEqual(saved)
    expect(provider.normalizeSettings({ ...saved, http: 'x' })).toEqual(saved)
  })
})
