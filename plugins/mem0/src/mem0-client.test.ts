import { describe, expect, it, vi } from 'vitest'
import { addMemory, deleteMemory, searchMemories, type Mem0Call } from './mem0-client.js'
import { cloudApi } from './mem0-cloud.js'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const call = (answer: () => Response | Promise<Response>, signal = new AbortController().signal) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => answer())
  const made: Mem0Call = { api: cloudApi('m0-secret'), hasKey: true, locale: 'zh-CN', signal, fetch }
  return { made, fetch, sent: () => {
    const [url, init] = fetch.mock.calls[0]!
    return { url, method: init?.method, headers: init?.headers, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, signal: init?.signal }
  } }
}
const failure = (run: Promise<unknown>) => run.then(() => 'nothing', (error: Error) => error.message)

describe('the Mem0 client, on the cloud', () => {
  it('searches with the entity id inside filters and a Token header', async () => {
    const { made, sent } = call(() => json({ results: [{ id: 'a', memory: 'likes tea', score: 0.9 }, { id: 'b' }] }))
    expect(await searchMemories(made, 'drinks', 'me', 3)).toEqual([{ id: 'a', memory: 'likes tea' }])
    expect(sent()).toEqual({
      url: 'https://api.mem0.ai/v3/memories/search/', method: 'POST',
      headers: { Authorization: 'Token m0-secret', Accept: 'application/json', 'Content-Type': 'application/json' },
      body: { query: 'drinks', filters: { user_id: 'me' }, top_k: 3 }, signal: made.signal
    })
  })

  it('adds one user message, inferred unless told not to', async () => {
    const queued = call(() => json({ event_id: 'e', status: 'PENDING' }))
    await addMemory(queued.made, 'I like tea', 'me')
    expect(queued.sent()).toMatchObject({ url: 'https://api.mem0.ai/v3/memories/add/', method: 'POST', body: { messages: [{ role: 'user', content: 'I like tea' }], user_id: 'me' } })
    expect(queued.sent().body).not.toHaveProperty('infer')
    const stored = call(() => json({ status: 'SUCCEEDED' }))
    await addMemory(stored.made, 'I like tea', 'me', { infer: false })
    expect(stored.sent().body).toMatchObject({ infer: false })
    expect(await failure(addMemory(call(() => json({ status: 'FAILED' })).made, 'x', 'me'))).toContain('没能保存')
  })

  it('deletes by id and says when there is none', async () => {
    const found = call(() => json({ message: 'Memory deleted successfully!' }))
    expect(await deleteMemory(found.made, 'abc-1')).toBe(true)
    expect(found.sent()).toMatchObject({ url: 'https://api.mem0.ai/v1/memories/abc-1/', method: 'DELETE', body: undefined })
    expect(await deleteMemory(call(() => json({}, 404)).made, 'abc-1')).toBe(false)
  })

  it('maps refusals and bad answers to messages without the key', async () => {
    expect(await failure(searchMemories(call(() => json({ detail: 'm0-secret' }, 401)).made, 'q', 'me', 1))).toBe('Mem0 拒绝了 API Key（401），请在插件设置里检查')
    expect(await failure(addMemory(call(() => json({}, 400)).made, 'x', 'me'))).toBe('Mem0 返回了 400')
    expect(await failure(deleteMemory(call(() => json({}, 500)).made, 'a'))).toBe('Mem0 返回了 500')
    expect(await failure(searchMemories(call(() => new Response('<html>')).made, 'q', 'me', 1))).toBe('Mem0 返回的内容无法识别')
    expect(await failure(searchMemories(call(() => { throw new TypeError('invalid header value "Token m0-secret"') }).made, 'q', 'me', 1))).toBe('无法连接 Mem0')
  })

  it('gives up when the signal aborts', async () => {
    const controller = new AbortController()
    const { made } = call(() => new Promise<Response>((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason))), controller.signal)
    const result = failure(searchMemories(made, 'q', 'me', 1))
    controller.abort()
    expect(await result).toBe('Mem0 没有及时回答')
  })
})
