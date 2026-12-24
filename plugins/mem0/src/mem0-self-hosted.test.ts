import { testPlugin } from '@antumi/plugin-sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import manifest from '../manifest.json' with { type: 'json' }
import { mem0Memory } from './mem0-memory.js'
import { mem0Tools } from './mem0-tools.js'

// Bodies as the open-source server (mem0ai 2.2.1) gave them.
const FOUND = { results: [{ id: 'e3a2826c-eba9-4aee-b417-057b719053bf', memory: '用户说过：我喜欢用 pnpm 装依赖', hash: 'c9c8e34debfb8619d6352a737acd672e', metadata: null, score: 0.298142412249518, created_at: '2026-12-24T05:18:04.969872+00:00', updated_at: '2026-12-24T05:18:04.969872+00:00', user_id: 'antumi', attributed_to: 'user' }] }
const ADDED = { results: [{ id: 'c3092b53-630c-4426-8b2e-3b8b212176b9', memory: 'likes tea', event: 'ADD', actor_id: null, role: 'user' }] }
const DELETED = { message: 'Memory deleted successfully' }

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
function selfHosted(answer: () => Response, { settings = {}, secrets = {}, locale }: { settings?: Record<string, string | boolean>; secrets?: Record<string, string>; locale?: string } = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => answer())
  const host = testPlugin({ manifest, memory: mem0Memory(fetch), tools: mem0Tools(fetch), secrets, settings: { serverUrl: 'http://localhost:8888', ...settings }, ...(locale ? { locale } : {}) })
  const sent = () => fetch.mock.calls.map(([url, init]) => ({ url, method: init?.method, headers: init?.headers, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }))
  return { host, fetch, sent }
}
const plain = { Accept: 'application/json', 'Content-Type': 'application/json' }
const text = 'which package manager?'

describe('a self-hosted server', () => {
  it('is searched without a key when none is filled in', async () => {
    const { host, sent } = selfHosted(() => json(FOUND))
    expect(await host.recall({ text })).toEqual({ title: '1 条记忆', text: '- 用户说过：我喜欢用 pnpm 装依赖' })
    expect(sent()).toEqual([{ url: 'http://localhost:8888/search', method: 'POST', headers: plain, body: { query: text, filters: { user_id: 'antumi' }, top_k: 5 } }])
    expect(await selfHosted(() => json({ results: [] })).host.recall({ text })).toBeNull()
  })

  it('gets the key in X-API-Key, never as an Authorization', async () => {
    const { host, sent } = selfHosted(() => json(FOUND), { secrets: { apiKey: ' m0sk_secret ' } })
    expect(await host.tool('mem0_search', { query: 'pnpm', limit: 2 })).toEqual({ text: '- [e3a2826c-eba9-4aee-b417-057b719053bf] 用户说过：我喜欢用 pnpm 装依赖' })
    expect(sent()[0]).toMatchObject({ headers: { ...plain, 'X-API-Key': 'm0sk_secret' }, body: { top_k: 2 } })
    expect(sent()[0]?.headers).not.toHaveProperty('Authorization')
  })

  it('is handed what was said, and stores an agent\'s text as written', async () => {
    const { host, sent } = selfHosted(() => json(ADDED), { settings: { userId: 'me', agentWrites: true } })
    await host.remember({ text: 'I like tea' })
    expect(await host.tool('mem0_add', { text: 'likes tea' })).toEqual({ text: '已添加到记忆库' })
    expect(sent()).toEqual([
      { url: 'http://localhost:8888/memories', method: 'POST', headers: plain, body: { messages: [{ role: 'user', content: 'I like tea' }], user_id: 'me' } },
      { url: 'http://localhost:8888/memories', method: 'POST', headers: plain, body: { messages: [{ role: 'user', content: 'likes tea' }], user_id: 'me', infer: false } }
    ])
    // Nothing worth keeping, or known already, is no failure.
    await selfHosted(() => json({ results: [] })).host.remember({ text: 'I like tea' })
  })

  it('deletes by id', async () => {
    const id = 'c3092b53-630c-4426-8b2e-3b8b212176b9'
    const { host, sent } = selfHosted(() => json(DELETED), { settings: { agentWrites: true } })
    expect(await host.tool('mem0_delete', { id })).toEqual({ text: '已删除这条记忆' })
    expect(sent()).toEqual([{ url: `http://localhost:8888/memories/${id}`, method: 'DELETE', headers: plain, body: undefined }])
    const gone = selfHosted(() => json({ detail: `Memory with id ${id} not found` }, 404), { settings: { agentWrites: true } })
    expect(await gone.host.tool('mem0_delete', { id })).toEqual({ text: '没有这条记忆', isError: true })
  })

  it('says whether a key is missing or refused, and names other failures without their text', async () => {
    const missing = selfHosted(() => json({ detail: 'Authentication required. Provide a Bearer token or X-API-Key header.' }, 401))
    await expect(missing.host.recall({ text })).rejects.toThrow('这台 Mem0 服务器需要 API Key（401），请在插件设置里填写')
    const wrong = selfHosted(() => json({ detail: 'Invalid API key.' }, 401), { secrets: { apiKey: 'wrong' } })
    await expect(wrong.host.recall({ text })).rejects.toThrow('Mem0 拒绝了 API Key（401），请在插件设置里检查')
    const upstream = selfHosted(() => json({ detail: 'Upstream provider error.', code: 'unknown', request_id: '2dc38112' }, 502))
    await expect(upstream.host.remember({ text })).rejects.toThrow('Mem0 返回了 502')
    const down = selfHosted(() => { throw new TypeError('fetch failed') })
    await expect(down.host.recall({ text })).rejects.toThrow('无法连接 Mem0')
  })
})

describe('a key of the other side', () => {
  it('is not sent', async () => {
    const own = selfHosted(() => json(FOUND), { secrets: { apiKey: 'm0-cloud-key' } })
    await expect(own.host.recall({ text })).rejects.toThrow('没有发给自建服务器')
    const cloud = selfHosted(() => json(FOUND), { settings: { serverUrl: '' }, secrets: { apiKey: 'm0sk_secret' } })
    await expect(cloud.host.recall({ text })).rejects.toThrow('没有发给 Mem0 云端')
    expect(own.fetch).not.toHaveBeenCalled()
    expect(cloud.fetch).not.toHaveBeenCalled()
  })

  it('leaves neither side to go on without what it needs', async () => {
    const none = selfHosted(() => json(FOUND), { settings: { serverUrl: '' } })
    await expect(none.host.recall({ text })).rejects.toThrow('请先在插件设置里填写 Mem0 的 API Key；用自建的 Mem0 则填写服务器地址')
    expect(none.fetch).not.toHaveBeenCalled()
  })
})

describe('an address over plain http', () => {
  it('is refused before anything is sent, unless the user allowed it', async () => {
    const refused = selfHosted(() => json(FOUND), { settings: { serverUrl: 'http://mem0.example.com:8888' }, secrets: { apiKey: 'k' } })
    await expect(refused.host.recall({ text })).rejects.toThrow('连接安全')
    expect(refused.fetch).not.toHaveBeenCalled()
    const allowed = selfHosted(() => json(FOUND), { settings: { serverUrl: 'http://mem0.example.com:8888', http: 'any' } })
    await allowed.host.recall({ text })
    expect(allowed.sent()[0]?.url).toBe('http://mem0.example.com:8888/search')
  })
})
