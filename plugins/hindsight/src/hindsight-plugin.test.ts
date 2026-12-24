import { readFile } from 'node:fs/promises'
import { PluginManifest } from '@antumi/plugin-sdk'
import { testPlugin } from '@antumi/plugin-sdk/testing'
import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error the market scripts carry no types
import { readManifest } from '../../../market/manifest-contract.mjs'
import manifest from '../manifest.json' with { type: 'json' }
import { localTime, recallMemories } from './hindsight-client.js'
import { hindsightMemory } from './hindsight-memory.js'
import { projectBank } from './hindsight-settings.js'
import { hindsightTools } from './hindsight-tools.js'

// Bodies as the open-source server (1.4.1) gave them.
const memory = (text: string) => ({ id: '4239ea07-a2a3-480b-8a38-1808afb55c1c', text, type: 'observation', entities: null, context: null, mentioned_at: '2026-12-24T07:00:00+00:00', document_id: null, metadata: {}, tags: [], proof_count: 1, scores: { final: 1.039, reranker: 0.944, semantic: 0.752, keyword: null } })
const found = (...texts: string[]) => ({ results: texts.map(memory), trace: null, entities: null, chunks: null, source_facts: null, source_facts_truncated: null })
const QUEUED = { success: true, bank_id: 'antumi', items_count: 1, async: true, operation_id: '063f443f-3e26-44aa-b4e7-7b154b19e363', operation_ids: null, usage: null }
const REFLECTED = { text: 'You use pnpm.', abstained: false, based_on: null, structured_output: null, usage: { input_tokens: 50, output_tokens: 25, total_tokens: 75 }, trace: null }
const UNAUTHORIZED = { detail: 'Authentication failed: Invalid API key' }

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status })
type Options = { settings?: Record<string, string | boolean>; secrets?: Record<string, string>; locale?: string }
function plugin(answer: () => Response | Promise<Response>, { settings = {}, secrets = {}, ...rest }: Options = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => answer())
  const host = testPlugin({ manifest, memory: hindsightMemory(fetch), tools: hindsightTools(fetch), secrets, settings: { serverUrl: 'http://localhost:8888', ...settings }, ...rest })
  const sent = () => fetch.mock.calls.map(([url, init]) => ({ url, method: init?.method, redirect: init?.redirect, headers: init?.headers, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }))
  return { host, fetch, sent }
}
const plain = { Accept: 'application/json', 'Content-Type': 'application/json' }
const BANK = 'http://localhost:8888/v1/default/banks/antumi'
const text = 'which package manager?'
const time = expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/)

describe('recall', () => {
  it('asks a self-hosted server for observations only, without a key when none is filled in', async () => {
    const { host, sent } = plugin(json(found('likes tea', 'works\n  in Go\r\n')))
    expect(await host.recall({ text: `  ${text} ` })).toEqual({ title: '2 条记忆', text: '- likes tea\n- works in Go' })
    expect(sent()).toEqual([{ url: `${BANK}/memories/recall`, method: 'POST', redirect: 'error', headers: plain, body: { query: text, max_tokens: 500, budget: 'low', types: ['observation'], query_timestamp: time, include: { entities: null } } }])
  })

  it('asks the cloud with the key as a Bearer token, about the bank and the amount set', async () => {
    const { host, sent } = plugin(json(found('a')), { settings: { serverUrl: '', bankId: '我的 库', maxTokens: '1000' }, secrets: { apiKey: ' hsk_secret ' }, locale: 'en' })
    expect(await host.recall({ text })).toEqual({ title: '1 memory', text: '- a' })
    expect(sent()[0]).toMatchObject({ url: `https://api.hindsight.ai/v1/default/banks/${encodeURIComponent('我的 库')}/memories/recall`, headers: { ...plain, Authorization: 'Bearer hsk_secret' }, body: { max_tokens: 1000 } })
  })

  it('looks up by the start of a long message, which is what recall has time for', async () => {
    const { host, sent } = plugin(json(found()))
    expect(await host.recall({ text: 'x'.repeat(5000) })).toBeNull()
    expect(sent()[0]?.body.query).toBe('x'.repeat(300))
  })

  it('stops before 4000 characters, cutting a first memory too long to fit', async () => {
    expect(await plugin(json(found(...Array(10).fill('m'.repeat(998))))).host.recall({ text })).toEqual({ title: '3 条记忆', text: Array(3).fill(`- ${'m'.repeat(998)}`).join('\n') })
    expect((await plugin(json(found('m'.repeat(5000)))).host.recall({ text }))?.text).toHaveLength(4000)
  })

  it('finds nothing in a bank not made yet, but does not take a wrong address for one', async () => {
    expect(await plugin(json({ detail: "Bank 'antumi' not found" }, 404)).host.recall({ text })).toBeNull()
    await expect(plugin(json({ detail: 'Not Found' }, 404)).host.recall({ text })).rejects.toThrow('检查服务器地址')
    await expect(plugin(() => new Response('<html>', { status: 404 })).host.recall({ text })).rejects.toThrow('检查服务器地址')
  })

  it('does not ask about a short message', async () => {
    const { host, fetch } = plugin(json(found('a')))
    expect(await host.recall({ text: '  好的 ' })).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('remember', () => {
  it('queues the message, saying whose words it is and when', async () => {
    const { host, sent } = plugin(json(QUEUED))
    const at = Date.parse('2026-12-24T07:00:00Z')
    await host.remember({ text: ' I moved to Austin ', at })
    expect(sent()).toMatchObject([{ url: `${BANK}/memories`, method: 'POST', body: { items: [{ content: 'I moved to Austin', context: expect.stringContaining('the user'), timestamp: localTime(at) }], async: true } }])
  })

  it('does nothing when the setting is off or the message is short', async () => {
    const off = plugin(json(QUEUED), { settings: { remember: false } })
    await off.host.remember({ text: 'I moved to Austin' })
    const short = plugin(json(QUEUED))
    await short.host.remember({ text: ' ok ' })
    expect(off.fetch).not.toHaveBeenCalled()
    expect(short.fetch).not.toHaveBeenCalled()
  })

  it('writes the time with this computer\'s offset', () => {
    const at = Date.parse('2026-12-24T07:00:00Z')
    expect(localTime(at)).toEqual(time)
    expect(Date.parse(localTime(at))).toBe(at)
  })
})

describe('a bank for each project', () => {
  const banks = (sent: { url: unknown }[]) => sent.map(({ url }) => /banks\/([^/]+)\//.exec(decodeURIComponent(String(url)))?.[1])

  it('is used for what is said in the project, asked and kept, and not by the tools', async () => {
    const { host, sent } = plugin(json({ ...found('a'), ...QUEUED }), { settings: { perProject: true, agentWrites: true } })
    await host.recall({ text, project: '/work/app' })
    await host.remember({ text, project: '/work/app' })
    await host.recall({ text })
    await host.tool('hindsight_recall', { query: 'drinks' })
    const own = projectBank('antumi', '/work/app')
    expect(own).toMatch(/^antumi-app-[0-9a-f]{8}$/)
    expect(banks(sent())).toEqual([own, own, 'antumi', 'antumi'])
  })

  it('is off unless turned on', async () => {
    const { host, sent } = plugin(json(found('a')))
    await host.recall({ text, project: '/work/app' })
    expect(banks(sent())).toEqual(['antumi'])
  })

  it('has a name that is the same every time, apart from another folder of the name, and one path segment', () => {
    expect(projectBank('b', '/work/app')).toBe(projectBank('b', '/work/app'))
    expect(projectBank('b', '/work/app')).not.toBe(projectBank('b', '/home/app'))
    expect(projectBank('b', 'C:\\Users\\me\\My App')).toMatch(/^b-My-App-[0-9a-f]{8}$/)
    expect(projectBank('b', '/工作/项目')).toMatch(/^b-项目-[0-9a-f]{8}$/)
    expect(projectBank('b', `/${'x'.repeat(200)}`)).toHaveLength(2 + 40 + 9)
    expect(projectBank('b', '/')).toMatch(/^b-[0-9a-f]{8}$/)
  })
})

describe('the agent tools', () => {
  it('searches everything the bank holds', async () => {
    const { host, sent } = plugin(json(found('likes\ntea')))
    expect(await host.tool('hindsight_recall', { query: 'drinks' })).toEqual({ text: '- likes tea' })
    expect(sent()[0]?.body).toEqual({ query: 'drinks', max_tokens: 2000, budget: 'mid', prefer_observations: true, query_timestamp: time, include: { entities: null } })
    expect(await plugin(json(found())).host.tool('hindsight_recall', { query: 'drinks' })).toEqual({ text: '没有找到相关记忆' })
    expect(await plugin(json(found())).host.tool('hindsight_recall', {})).toMatchObject({ isError: true })
  })

  it('reflects', async () => {
    const { host, sent } = plugin(json(REFLECTED))
    expect(await host.tool('hindsight_reflect', { query: 'habits?' })).toEqual({ text: 'You use pnpm.' })
    expect(sent()).toMatchObject([{ url: `${BANK}/reflect`, body: { query: 'habits?', budget: 'low' } }])
    expect(await plugin(json(REFLECTED)).host.tool('hindsight_reflect', { query: ' ' })).toMatchObject({ isError: true })
  })

  it('refuses to add until the user allows it', async () => {
    const refused = plugin(json(QUEUED))
    const answer = await refused.host.tool('hindsight_retain', { text: 'likes tea' })
    expect(answer.isError).toBe(true)
    expect(answer.text).toContain('允许智能体添加记忆')
    expect(refused.fetch).not.toHaveBeenCalled()
    const allowed = plugin(json(QUEUED), { settings: { agentWrites: true } })
    expect(await allowed.host.tool('hindsight_retain', { text: 'likes tea' })).toEqual({ text: '已交给 Hindsight 保存，提取完才能查到' })
    expect(allowed.sent()).toMatchObject([{ url: `${BANK}/memories`, body: { items: [{ content: 'likes tea' }], async: true } }])
    expect(await allowed.host.tool('hindsight_retain', {})).toMatchObject({ isError: true })
  })
})

describe('failures', () => {
  const failure = (answer: () => Response | Promise<Response>, options?: Options) => plugin(answer, options).host.recall({ text }).then(() => 'nothing', (error: Error) => error.message)

  it('are put in our own words, without the key or what the server said', async () => {
    const secrets = { apiKey: 'hsk_secret' }
    expect(await failure(json(UNAUTHORIZED, 401))).toBe('这台 Hindsight 服务器需要 API Key（401），请在插件设置里填写')
    expect(await failure(json(UNAUTHORIZED, 401), { secrets })).toBe('Hindsight 拒绝了 API Key（401），请在插件设置里检查')
    expect(await failure(json({ detail: 'hsk_secret' }, 403), { secrets })).toBe('Hindsight 拒绝了 API Key（403），请在插件设置里检查')
    expect(await failure(json({ detail: text }, 503))).toBe('Hindsight 返回了 503')
    expect(await failure(() => new Response('<html>'))).toBe('Hindsight 返回的内容无法识别')
    expect(await failure(() => { throw new TypeError('invalid header value "Bearer hsk_secret"') }, { secrets })).toBe('无法连接 Hindsight')
    await expect(plugin(json({ success: false })).host.remember({ text })).rejects.toThrow('无法识别')
  })

  it('say so when the signal aborts', async () => {
    const controller = new AbortController()
    const fetch = () => new Promise<Response>((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason)))
    const recalled = recallMemories({ base: 'http://localhost:8888', apiKey: undefined, bankId: 'antumi', locale: 'zh-CN', signal: controller.signal, fetch }, text, { depth: 'quick', maxTokens: 500 })
    controller.abort()
    await expect(recalled).rejects.toThrow('Hindsight 没有及时回答')
  })

  it('come before anything is sent when a setting cannot work', async () => {
    for (const [settings, message] of [
      [{ serverUrl: '' }, '请先在插件设置里填写 Hindsight 的 API Key；用自建的 Hindsight 则填写服务器地址'],
      [{ bankId: 'a/b' }, '记忆库名称里不能有 /'], [{ bankId: '..' }, '记忆库名称里不能有 /'],
      [{ serverUrl: 'http://hindsight.example.com:8888' }, '连接安全']
    ] as const) {
      const { host, fetch } = plugin(json(found('a')), { settings })
      await expect(host.recall({ text })).rejects.toThrow(message)
      expect(fetch).not.toHaveBeenCalled()
    }
    const allowed = plugin(json(found('a')), { settings: { serverUrl: 'http://hindsight.example.com:8888', http: 'any' } })
    expect(await allowed.host.recall({ text })).not.toBeNull()
  })
})

describe('the manifest', () => {
  it('passes the market contract', async () => {
    const read = readManifest(await readFile(new URL('../manifest.json', import.meta.url)))
    expect(read.errors).toBeUndefined()
    expect(read.manifest.contributes.memory).toEqual(manifest.contributes.memory)
  })

  it('ties the key to the server address, and asks for one only without an address', () => {
    const settings = PluginManifest.parse(manifest).contributes.settings
    expect(settings?.find((field) => field.key === 'serverUrl')).toMatchObject({ required: false, bindsCredential: true })
    expect(settings?.find((field) => field.key === 'apiKey')).toMatchObject({ type: 'secret', required: true, requiredUnless: 'serverUrl' })
  })
})
