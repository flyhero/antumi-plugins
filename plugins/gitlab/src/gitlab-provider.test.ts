import { describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENT_BYTES, MAX_TASK_IMAGES, MAX_SOURCE_IMAGE_BYTES, MAX_SNAPSHOT_LENGTH, type LoginPrompt, type SourceIssue } from '@antumi/plugin-sdk'
import { GitLabClient, type GitLabApi, type GitLabCredentials, type GitLabIssue } from './gitlab-client.js'
import { gitlabProvider } from './gitlab-provider.js'
import { DEFAULT_GITLAB_QUERY, parseQuery, type GitLabFilter } from './gitlab-settings.js'
import { SourceError } from './source-error.js'
import { gitlabImages } from './gitlab-images.js'

const signal = new AbortController().signal
const summary: SourceIssue = {
  key: 'acme/widgets#7',
  title: 'Fix login',
  url: 'https://gitlab.com/acme/widgets/-/issues/7',
  status: 'opened',
  statusCategory: 'todo',
  type: 'Issue',
  priority: 'P1',
  updatedAt: 1
}
const issue: GitLabIssue = {
  ...summary,
  project: 'acme/widgets',
  author: 'ann',
  assigneeNames: ['qingfei'],
  body: 'The login form fails.',
  labels: ['P1', 'bug'],
  comments: [{ author: 'bob', created: Date.parse('2026-09-21T08:00:00Z'), body: 'Reproduced.' }],
  commentTotal: 3
}
const credential = { kind: 'token', payload: { token: 'good' } }
const secret = 'e347c11f3d02db441cb670dd122b111d'

type Seen = { base: string; credentials: GitLabCredentials }

function fakeApi(validToken: string, seen: Seen[], lists: [GitLabFilter, string][] = []): (base: string, credentials: GitLabCredentials) => GitLabApi {
  return (base, credentials) => ({
    myself: async () => {
      seen.push({ base, credentials })
      if (credentials.token !== validToken) throw new SourceError('auth-failed', '401 Unauthorized')
      return { username: 'qingfei' }
    },
    list: async (filter, project) => (lists.push([filter, project]), [summary]),
    issue: async () => issue
  })
}

describe('gitlabProvider', () => {
  it('asks only for a token, checks it against the configured instance and retries authentication failures', async () => {
    const seen: Seen[] = []
    const prompts: LoginPrompt[] = []
    const answers = [' bad ', 'good']
    const provider = gitlabProvider(fakeApi('good', seen))
    const result = await provider.login(
      { prompt: async (prompt) => (prompts.push(prompt), answers.shift() ?? ''), notify: () => {} },
      { baseUrl: 'https://Example.com/gitlab/' },
      signal
    )
    expect(result).toEqual({ credential: { kind: 'token', payload: { token: 'good' } }, account: 'qingfei' })
    expect(prompts.map((prompt) => prompt.kind)).toEqual(['secret', 'secret'])
    expect(prompts[0]?.link?.url).toBe('https://example.com/gitlab/-/profile/personal_access_tokens?name=Antumi&scopes=api')
    expect(prompts[0]?.hint).toContain('read_api')
    expect(prompts[1]?.error).toBe('Access token 不对或已过期，请重新输入')
    expect(seen).toEqual([
      { base: 'https://example.com/gitlab', credentials: { token: 'bad' } },
      { base: 'https://example.com/gitlab', credentials: { token: 'good' } }
    ])
  })

  it('stops asking after three wrong tokens and passes other failures through', async () => {
    const prompts: LoginPrompt[] = []
    const provider = gitlabProvider(fakeApi('good', []))
    await expect(provider.login({ prompt: async (prompt) => (prompts.push(prompt), 'bad'), notify: () => {} }, {}, signal)).rejects.toMatchObject({ code: 'auth-failed' })
    expect(prompts).toHaveLength(3)
    const down = gitlabProvider(() => ({ ...fakeApi('good', [])('', { token: '' }), myself: async () => { throw new SourceError('request-failed', 'GitLab answered 502') } }))
    await expect(down.login({ prompt: async () => 'good', notify: () => {} }, {}, signal)).rejects.toMatchObject({ code: 'request-failed' })
  })

  it('reads its environment credential', () => {
    const provider = gitlabProvider(fakeApi('good', []))
    expect(provider.envCredential?.({ ANTUMI_GITLAB_TOKEN: 'token' })).toEqual({ kind: 'token', payload: { token: 'token' } })
    expect(provider.envCredential?.({ ANTUMI_GITHUB_TOKEN: 'token' })).toBeNull()
  })

  it('lists with the filter and project, and builds an untrusted markdown snapshot on fetch', async () => {
    const lists: [GitLabFilter, string][] = []
    const provider = gitlabProvider(fakeApi('good', [], lists))
    expect(await provider.list({ query: 'state=all', project: 'acme' }, credential, signal)).toEqual([summary])
    expect(await provider.list({}, credential, signal)).toEqual([summary])
    expect(lists).toEqual([[[['state', 'all']], 'acme'], [parseQuery(DEFAULT_GITLAB_QUERY), '']])
    const detail = await provider.fetch({}, credential, 'acme/widgets#7', signal)
    expect(detail).toMatchObject(summary)
    expect(detail.markdown).toContain('项目：acme/widgets')
    expect(detail.markdown).toContain('作者：ann')
    expect(detail.markdown).toContain('处理人：qingfei')
    expect(detail.markdown).toContain('The login form fails.')
    expect(detail.markdown).toContain('这里是最近 1 条，更早的 2 条在 GitLab 上')
    expect(detail.markdown).toContain('**bob**')
    await expect(provider.fetch({}, credential, 'not a key', signal)).rejects.toMatchObject({ code: 'not-found' })
  })

  it('keeps one client per instance and token, so a token never reaches another address', async () => {
    const made: string[] = []
    const provider = gitlabProvider((base, credentials) => (made.push(`${base} ${credentials.token}`), fakeApi('good', [])(base, credentials)))
    await provider.list({ baseUrl: 'https://a.example' }, credential, signal)
    await provider.list({ baseUrl: 'https://A.example/' }, credential, signal)
    await provider.list({ baseUrl: 'https://b.example' }, credential, signal)
    expect(made).toEqual(['https://a.example good', 'https://b.example good'])
    await expect(provider.list({ baseUrl: 'ftp://a.example' }, credential, signal)).rejects.toMatchObject({ code: 'invalid-settings' })
    await expect(provider.list({}, { kind: 'token', payload: {} }, signal)).rejects.toMatchObject({ code: 'not-configured' })
  })

  it('reads through a real client against the instance it is set to', async () => {
    const urls: string[] = []
    const provider = gitlabProvider((base, credentials) => new GitLabClient(base, credentials, async (input) => {
      urls.push(String(input))
      return Response.json([])
    }))
    await provider.list({ baseUrl: 'http://git.intra/gitlab', project: 'team/app' }, credential, signal)
    expect(urls).toHaveLength(1)
    expect(urls[0]).toMatch(/^http:\/\/git\.intra\/gitlab\/api\/v4\/projects\/team%2Fapp\/issues\?scope=assigned_to_me&state=opened&order_by=updated_at/)
  })

  it('defers image downloads when Antumi asks for text and keeps partial failures readable', async () => {
    const body = `![first](/uploads/${secret}/first.png) ![second](/uploads/${secret}/second.png)`
    const pictured = { ...issue, body, images: gitlabImages(body, 'https://gitlab.com', 'acme/widgets') }
    const download = vi.fn(async (image: { filename: string }) => {
      if (image.filename === 'second.png') throw new Error('no access')
      return new Uint8Array([1, 2, 3])
    })
    const provider = gitlabProvider(() => ({ ...fakeApi('good', [])('', { token: 'good' }), issue: async () => pictured, download }))
    const text = await provider.fetch({}, credential, issue.key, signal, { images: false })
    expect(text).toMatchObject({ images: [], imagesDeferred: 2 })
    expect(text.markdown).toContain('2 张图片稍后下载')
    expect(download).not.toHaveBeenCalled()
    const full = await provider.fetch({}, credential, issue.key, signal)
    expect(full.images).toEqual([{ name: 'first', bytes: new Uint8Array([1, 2, 3]) }])
    expect(full.markdown).toContain(body)
    expect(full.markdown).toContain('另有 1 张图片未能下载')
    expect(download).toHaveBeenCalledTimes(2)
  })

  it('bounds image counts and the total bytes carried over the plugin protocol', async () => {
    const images = Array.from({ length: MAX_TASK_IMAGES + 2 }, (_, index) => ({ id: String(index), name: String(index), project: 'acme/widgets', secret, filename: `${index}.png` }))
    const download = vi.fn(async () => new Uint8Array([1]))
    const api = { ...fakeApi('good', [])('', { token: 'good' }), issue: async () => ({ ...issue, images }), download }
    const provider = gitlabProvider(() => api)
    const full = await provider.fetch({}, credential, issue.key, signal)
    expect(full.images).toHaveLength(MAX_TASK_IMAGES)
    expect(download).toHaveBeenCalledTimes(MAX_TASK_IMAGES)
    expect(full.markdown).toContain('另有 2 张图片未能下载')
    const large = gitlabProvider(() => ({ ...api, download: async () => new Uint8Array(MAX_ATTACHMENT_BYTES) }))
    const bounded = await large.fetch({}, credential, issue.key, signal)
    expect(bounded.images.reduce((size, image) => size + image.bytes.length, 0)).toBe(MAX_SOURCE_IMAGE_BYTES)
    expect(bounded.images).toHaveLength(5)
  })

  it('does not swallow cancellation or exceed the snapshot limit with image outcome notes', async () => {
    const controller = new AbortController()
    const images = gitlabImages(`![](/uploads/${secret}/a.png)`, 'https://gitlab.com', 'acme/widgets')
    const api = { ...fakeApi('good', [])('', { token: 'good' }), issue: async () => ({ ...issue, body: 'x'.repeat(MAX_SNAPSHOT_LENGTH), images }) }
    const cancelled = gitlabProvider(() => ({ ...api, download: async () => { controller.abort(); throw new Error('cancelled') } }))
    await expect(cancelled.fetch({}, credential, issue.key, controller.signal)).rejects.toBeDefined()
    const failed = await gitlabProvider(() => ({ ...api, download: async () => { throw new Error('404') } })).fetch({}, credential, issue.key, signal)
    expect(failed.markdown.length).toBeLessThanOrEqual(MAX_SNAPSHOT_LENGTH)
    expect(failed.markdown).toContain('另有 1 张图片未能下载')
  })
})
