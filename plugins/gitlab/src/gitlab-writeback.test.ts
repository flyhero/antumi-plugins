import { describe, expect, it } from 'vitest'
import { PluginManifest } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { GitLabClient } from './gitlab-client.js'
import { gitlabProvider } from './gitlab-provider.js'

type Call = { method: string; url: URL; body: unknown }

const signal = new AbortController().signal
const base = 'https://gitlab.example.com'
const settings = { baseUrl: base }
const credential = { kind: 'token', payload: { token: 'secret' } } as const
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })
const ann = { id: 11, username: 'ann' }
const bob = { id: 22, username: 'bob' }
const me = { id: 1001, username: 'qingfei' }
const row = (overrides: Record<string, unknown> = {}) => ({
  iid: 7, title: 'Fix login', web_url: `${base}/acme/widgets/-/issues/7`, state: 'opened', user_notes_count: 0,
  author: ann, assignees: [], issue_type: 'issue', references: { full: 'acme/widgets#7' }, ...overrides
})
const ISSUE = '/api/v4/projects/acme%2Fwidgets/issues/7'

const viewer = { id: '1001', name: 'qingfei' }
const scope = { id: 'acme/widgets', name: 'acme/widgets' }
const issueFacts = { viewer, reporter: { id: '11', name: 'ann' }, assignees: [], type: { id: 'issue', name: 'Issue' }, scope }

// A GitLab that answers the issue read with current, who the token is with user, and every write with reply.
function gitlab(current: Record<string, unknown>, reply: (call: Call) => Response = () => json({}), user: () => Response = () => json(me)) {
  const calls: Call[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const call = { method: init?.method ?? 'GET', url: new URL(String(input)), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
    calls.push(call)
    expect(init?.redirect).toBe('manual')
    expect(init?.signal).toBeDefined()
    expect(call.url.origin).toBe(base)
    if (call.method !== 'GET') return reply(call)
    if (call.url.pathname === '/api/v4/user') return user()
    if (call.url.pathname === '/api/v4/users/22') return json({ ...bob, username: 'bob-renamed' })
    if (call.url.pathname.startsWith('/api/v4/users/')) return json({ message: '404 User Not Found' }, 404)
    return json(current)
  }
  return { provider: gitlabProvider((url, credentials) => new GitLabClient(url, credentials, fetchImpl)), calls }
}
const facts = (current: Record<string, unknown>, user?: () => Response) => gitlab(current, undefined, user).provider.transitions(settings, credential, 'acme/widgets#7', signal)

describe('GitLab writeback', () => {
  it('offers closing an open issue and reopening a closed one', async () => {
    expect(await facts(row())).toEqual({
      status: 'opened', statusCategory: 'todo', options: [{ id: 'close', name: 'closed', action: 'Close', category: 'done' }], ...issueFacts
    })
    expect(await facts(row({ state: 'closed' }))).toEqual({
      status: 'closed', statusCategory: 'done', options: [{ id: 'reopen', name: 'opened', action: 'Reopen', category: 'todo' }], ...issueFacts
    })
    expect((await facts(row({ state: 'locked' }))).options).toEqual([])
  })

  it('closes an issue with a state event and reports the state GitLab answers with', async () => {
    const { provider, calls } = gitlab(row(), () => json(row({ state: 'closed' })))
    expect(await provider.transition(settings, credential, 'acme/widgets#7', 'close', signal)).toEqual({ status: 'closed', statusCategory: 'done' })
    expect(calls.map((call) => [call.method, call.url.pathname, call.body])).toEqual([
      ['GET', ISSUE, undefined],
      ['PUT', ISSUE, { state_event: 'close' }]
    ])
    const reopened = gitlab(row({ state: 'closed' }), () => json(row()))
    expect(await reopened.provider.transition(settings, credential, 'acme/widgets#7', 'reopen', signal)).toEqual({ status: 'opened', statusCategory: 'todo' })
    expect(reopened.calls.at(-1)?.body).toEqual({ state_event: 'reopen' })
  })

  it('refuses a move the issue cannot make now without writing', async () => {
    const { provider, calls } = gitlab(row({ state: 'closed' }))
    await expect(provider.transition(settings, credential, 'acme/widgets#7', 'close', signal)).rejects.toMatchObject({ code: 'request-failed', message: expect.stringContaining('不能这样改状态') })
    await expect(provider.transition(settings, credential, 'acme/widgets#7', 'merge', signal)).rejects.toMatchObject({ code: 'request-failed' })
    expect(calls.every((call) => call.method === 'GET')).toBe(true)
  })

  it('posts Markdown as it is and returns the id comment sync reads back', async () => {
    const markdown = '做完了：\n\n- 修复登录\n- 见 !8\n\n```ts\nconst a = `<b>`\n```'
    const { provider, calls } = gitlab(row(), () => json({ id: 1234567, body: markdown, system: false, created_at: '2026-11-01T00:00:00Z', author: me }, 201))
    expect(await provider.comment(settings, credential, 'acme/widgets#7', { markdown, writeId: '8d7a0a3e-1c1d-4c77-9b55-5b1a3c1f2e9d' }, signal)).toEqual({
      id: '1234567', url: `${base}/acme/widgets/-/issues/7#note_1234567`
    })
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { body: markdown } })
    expect(calls.at(-1)?.url.pathname).toBe(`${ISSUE}/notes`)

    // Comment sync reports the same comment under the same id.
    const synced = new GitLabClient(base, { token: 'secret' }, async (input) => new URL(String(input)).pathname.endsWith('/notes')
      ? json([{ id: 1234567, body: markdown, created_at: '2026-11-01T00:00:00Z', author: me }])
      : json(row({ user_notes_count: 1 })))
    const page = await synced.commentChanges('acme/widgets#7', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    expect(page.comments[0]?.id).toBe('1234567')
  })

  it('writes mentions as @username, looked up by id, and falls back to the name it was given', async () => {
    const { provider, calls } = gitlab(row(), () => json({ id: 9 }, 201))
    const mentions = [{ id: '22', name: 'bob' }, { id: '33', name: 'carol' }, { id: '22', name: 'bob' }, { id: 'x', name: 'not a@name' }]
    await provider.comment(settings, credential, 'acme/widgets#7', { markdown: 'Can you confirm?', writeId: 'w', mentions }, signal)
    expect(calls.map((call) => [call.method, call.url.pathname])).toEqual([
      ['GET', ISSUE], ['GET', '/api/v4/users/22'], ['GET', '/api/v4/users/33'], ['GET', '/api/v4/users/22'], ['POST', `${ISSUE}/notes`]
    ])
    expect(calls.at(-1)?.body).toEqual({ body: '@bob-renamed @carol Can you confirm?' })
  })

  it('tells a token that cannot write to sign in again with the api scope', async () => {
    const denials = [
      json({ error: 'insufficient_scope', error_description: 'The request requires higher privileges than provided by the access token.', scope: 'api' }, 403),
      json({ message: '403 Forbidden' }, 403),
      json({ message: '404 Not found' }, 404)
    ]
    for (const denied of denials) {
      const failure = gitlab(row(), () => denied.clone()).provider.comment(settings, credential, 'acme/widgets#7', { markdown: 'hi', writeId: 'w' }, signal)
      await expect(failure).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('api 权限范围') })
      const move = gitlab(row(), () => denied.clone()).provider.transition(settings, credential, 'acme/widgets#7', 'close', signal)
      await expect(move).rejects.toMatchObject({ code: 'forbidden' })
    }
  })

  it('does not take a rate limit, a locked discussion or a refused write for missing permission', async () => {
    const limited = gitlab(row(), () => json({ message: 'Retry later' }, 429))
    await expect(limited.provider.comment(settings, credential, 'acme/widgets#7', { markdown: 'hi', writeId: 'w' }, signal)).rejects.toMatchObject({ code: 'request-failed', message: expect.stringContaining('频繁') })
    const locked = gitlab(row(), () => json({ message: '403 Forbidden - Your note could not be created because the discussion is locked' }, 403))
    await expect(locked.provider.comment(settings, credential, 'acme/widgets#7', { markdown: 'hi', writeId: 'w' }, signal)).rejects.toMatchObject({ code: 'request-failed', message: expect.stringContaining('锁定') })
    const refused = gitlab(row(), () => json({ message: { note: ['is too long'] } }, 400))
    await expect(refused.provider.comment(settings, credential, 'acme/widgets#7', { markdown: 'hi', writeId: 'w' }, signal)).rejects.toMatchObject({ code: 'request-failed', message: expect.stringContaining('is too long') })
    const expired = gitlab(row(), () => json({ message: '401 Unauthorized' }, 401))
    await expect(expired.provider.transition(settings, credential, 'acme/widgets#7', 'close', signal)).rejects.toMatchObject({ code: 'auth-failed' })
  })

  it('reports a missing issue as not found before writing', async () => {
    const calls: string[] = []
    const provider = gitlabProvider((url, credentials) => new GitLabClient(url, credentials, async (_input, init) => (calls.push(init?.method ?? 'GET'), json({ message: '404 Not found' }, 404))))
    await expect(provider.comment(settings, credential, 'acme/widgets#404', { markdown: 'hi', writeId: 'w' }, signal)).rejects.toMatchObject({ code: 'not-found' })
    await expect(provider.transitions(settings, credential, 'acme/widgets#404', signal)).rejects.toMatchObject({ code: 'not-found' })
    await expect(provider.transition(settings, credential, '../x#1', 'reopen', signal)).rejects.toMatchObject({ code: 'not-found' })
    expect(calls).toEqual(['GET', 'GET'])
  })
})

describe('GitLab ownership facts', () => {
  it('reports who the token is and everyone an issue is assigned to, by numeric id', async () => {
    const { provider, calls } = gitlab(row({ assignees: [me, bob], issue_type: 'incident', references: { full: 'acme/sub/widgets#7' } }))
    expect(await provider.transitions(settings, credential, 'acme/sub/widgets#7', signal)).toMatchObject({
      viewer, assignees: [{ id: '1001', name: 'qingfei' }, { id: '22', name: 'bob' }], reporter: { id: '11', name: 'ann' },
      type: { id: 'incident', name: 'Incident' }, scope: { id: 'acme/sub/widgets', name: 'acme/sub/widgets' }
    })
    expect(calls.map((call) => call.url.pathname)).toEqual(['/api/v4/projects/acme%2Fsub%2Fwidgets/issues/7', '/api/v4/user'])
  })

  it('reads the single assignee older versions send', async () => {
    expect((await facts(row({ assignees: undefined, assignee: bob }))).assignees).toEqual([{ id: '22', name: 'bob' }])
    expect((await facts(row({ assignees: undefined, assignee: null }))).assignees).toEqual([])
  })

  it('leaves out what GitLab does not tell rather than guess', async () => {
    const bare = await facts(row({ author: undefined, assignees: undefined }))
    expect(bare).not.toHaveProperty('assignees')
    expect(bare).not.toHaveProperty('reporter')
    expect(bare).not.toHaveProperty('statusId')
    // An author who is gone is no reporter; one without an id cannot be matched to the viewer.
    expect((await facts(row({ author: null }))).reporter).toBeNull()
    expect(await facts(row({ assignees: [{ username: 'bob' }] }))).not.toHaveProperty('assignees')
  })

  it('leaves the viewer out when GitLab will not say who the token is, and fails on any other error', async () => {
    const hidden = await facts(row({ assignees: [me] }), () => json({ message: '403 Forbidden' }, 403))
    expect(hidden).not.toHaveProperty('viewer')
    expect(hidden.assignees).toEqual([{ id: '1001', name: 'qingfei' }])
    await expect(facts(row(), () => json({ message: 'Retry later' }, 429))).rejects.toMatchObject({ code: 'request-failed' })
    await expect(facts(row(), () => json({ message: '500 Internal Server Error' }, 500))).rejects.toMatchObject({ code: 'request-failed' })
    await expect(facts(row(), () => json({ message: '401 Unauthorized' }, 401))).rejects.toMatchObject({ code: 'auth-failed' })
  })
})

describe('GitLab manifest', () => {
  const parsed = PluginManifest.parse(manifest)
  const [source] = parsed.contributes.sources ?? []
  const values = (stage: unknown) => (typeof stage === 'object' && stage !== null && 'presets' in stage && Array.isArray(stage.presets) ? stage.presets.map((preset) => String(preset.value)) : stage)

  it('keeps the identity other parts of Antumi rely on', () => {
    expect(parsed).toMatchObject({ id: 'antumi.gitlab', env: ['ANTUMI_GITLAB_TOKEN'] })
    expect(source).toMatchObject({ id: 'gitlab', name: 'GitLab', commentSync: 1, writeback: 1, commentMentions: 1 })
    expect(source?.settings.map((field) => [field.key, field.default])).toEqual([
      ['baseUrl', 'https://gitlab.com'], ['project', undefined], ['query', 'scope=assigned_to_me&state=opened']
    ])
    expect(source?.settings.find((field) => field.key === 'baseUrl')?.bindsCredential).toBe(true)
  })

  it('offers closing only when the work is accepted, for every issue type', () => {
    expect(source?.writebackTypes?.map((type) => [type.id, type.mode])).toEqual([['issue', 'on'], ['incident', 'on'], ['task', 'on']])
    for (const rules of [source?.writebackRules, ...(source?.writebackTypes ?? []).map((type) => type.rules)]) {
      expect(values(rules?.start)).toBe(false)
      expect(values(rules?.review)).toBe(false)
      expect(values(rules?.done)).toEqual(['closed'])
    }
  })
})
