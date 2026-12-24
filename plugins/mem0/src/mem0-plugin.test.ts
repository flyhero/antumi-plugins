import { readFile } from 'node:fs/promises'
import { PluginManifest } from '@antumi/plugin-sdk'
import { testPlugin } from '@antumi/plugin-sdk/testing'
import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error the market scripts carry no types
import { readManifest } from '../../../market/manifest-contract.mjs'
import manifest from '../manifest.json' with { type: 'json' }
import { mem0Memory } from './mem0-memory.js'
import { mem0Tools } from './mem0-tools.js'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
function plugin(options: { results?: { id: string; memory: string }[]; status?: number; settings?: Record<string, string | boolean>; secrets?: Record<string, string>; locale?: string } = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url) => json(String(url).includes('/search/') ? { results: options.results ?? [] } : { status: 'PENDING' }, options.status ?? 200))
  const host = testPlugin({
    manifest, memory: mem0Memory(fetch), tools: mem0Tools(fetch),
    secrets: options.secrets ?? { apiKey: 'm0-secret' },
    ...(options.settings ? { settings: options.settings } : {}), ...(options.locale ? { locale: options.locale } : {})
  })
  const bodies = () => fetch.mock.calls.map(([, init]) => (typeof init?.body === 'string' ? JSON.parse(init.body) : undefined))
  return { host, fetch, bodies }
}

describe('recall', () => {
  it('lists each memory on one line, with the settings it was given', async () => {
    const { host, bodies } = plugin({ results: [{ id: '1', memory: 'likes tea' }, { id: '2', memory: 'works\n  in Go\r\n' }] })
    expect(await host.recall({ text: '  what should I drink?  ' })).toEqual({ title: '2 条记忆', text: '- likes tea\n- works in Go' })
    expect(bodies()).toEqual([{ query: 'what should I drink?', filters: { user_id: 'antumi' }, top_k: 5 }])
    const own = plugin({ settings: { userId: 'me', topK: '20' }, locale: 'en', results: [{ id: '1', memory: 'a' }] })
    expect(await own.host.recall({ text: 'x'.repeat(5000) })).toEqual({ title: '1 memory', text: '- a' })
    expect(own.bodies()).toEqual([{ query: 'x'.repeat(2000), filters: { user_id: 'me' }, top_k: 20 }])
  })

  it('stops before 4000 characters, cutting a first memory too long to fit', async () => {
    const many = plugin({ results: Array.from({ length: 10 }, (_, i) => ({ id: `${i}`, memory: 'm'.repeat(998) })) })
    expect(await many.host.recall({ text: 'anything' })).toEqual({ title: '3 条记忆', text: Array(3).fill(`- ${'m'.repeat(998)}`).join('\n') })
    const one = plugin({ results: [{ id: '1', memory: 'm'.repeat(5000) }] })
    expect((await one.host.recall({ text: 'anything' }))?.text).toHaveLength(4000)
  })

  it('adds nothing without results, and does not ask about a short message', async () => {
    expect(await plugin().host.recall({ text: 'anything' })).toBeNull()
    const short = plugin()
    expect(await short.host.recall({ text: '  好的 ' })).toBeNull()
    expect(short.fetch).not.toHaveBeenCalled()
  })

  it('lets failures surface', async () => {
    await expect(plugin({ status: 401 }).host.recall({ text: 'anything' })).rejects.toThrow('API Key（401）')
    await expect(plugin({ status: 503 }).host.recall({ text: 'anything' })).rejects.toThrow('503')
    await expect(plugin({ secrets: {} }).host.recall({ text: 'anything' })).rejects.toThrow(/API Key.*服务器地址/)
  })
})

describe('remember', () => {
  it('hands the message over as one user message, with when it was sent', async () => {
    const { host, bodies } = plugin()
    await host.remember({ text: ' I moved to Austin ', at: 1798099200999 })
    expect(bodies()).toEqual([{ messages: [{ role: 'user', content: 'I moved to Austin' }], user_id: 'antumi', timestamp: 1798099200 }])
  })

  it('does nothing when the setting is off or the message is short', async () => {
    const off = plugin({ settings: { remember: false } })
    await off.host.remember({ text: 'I moved to Austin' })
    const short = plugin()
    await short.host.remember({ text: ' ok ' })
    expect(off.fetch).not.toHaveBeenCalled()
    expect(short.fetch).not.toHaveBeenCalled()
  })

  it('lets failures surface', async () => {
    await expect(plugin({ status: 500 }).host.remember({ text: 'I moved to Austin' })).rejects.toThrow('500')
  })
})

describe('the agent tools', () => {
  it('searches with ids, up to the limit asked for', async () => {
    const { host, bodies } = plugin({ results: [{ id: 'a-1', memory: 'likes\ntea' }] })
    expect(await host.tool('mem0_search', { query: 'drinks', limit: 99 })).toEqual({ text: '- [a-1] likes tea' })
    expect(bodies()).toEqual([{ query: 'drinks', filters: { user_id: 'antumi' }, top_k: 20 }])
    expect(await plugin().host.tool('mem0_search', { query: 'drinks' })).toEqual({ text: '没有找到相关记忆' })
    expect(await plugin().host.tool('mem0_search', {})).toMatchObject({ isError: true })
  })

  it('refuses to add or delete until the user allows it', async () => {
    const { host, fetch } = plugin()
    for (const [name, args] of [['mem0_add', { text: 'x' }], ['mem0_delete', { id: 'a-1' }]] as const) {
      const answer = await host.tool(name, args)
      expect(answer.isError).toBe(true)
      expect(answer.text).toContain('允许智能体添加和删除记忆')
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('adds as written and deletes once allowed', async () => {
    const { host, fetch, bodies } = plugin({ settings: { agentWrites: true } })
    expect(await host.tool('mem0_add', { text: 'likes tea' })).toEqual({ text: '已添加到记忆库' })
    expect(bodies()[0]).toEqual({ messages: [{ role: 'user', content: 'likes tea' }], user_id: 'antumi', infer: false })
    expect(await host.tool('mem0_delete', { id: 'a-1' })).toEqual({ text: '已删除这条记忆' })
    expect(await host.tool('mem0_delete', { id: '../entities' })).toMatchObject({ isError: true })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(await plugin({ settings: { agentWrites: true }, status: 404 }).host.tool('mem0_delete', { id: 'a-1' })).toEqual({ text: '没有这条记忆', isError: true })
  })
})

describe('the manifest', () => {
  it('passes the market contract', async () => {
    const read = readManifest(await readFile(new URL('../manifest.json', import.meta.url)))
    expect(read.errors).toBeUndefined()
    expect(read.manifest.contributes.memory).toEqual(manifest.contributes.memory)
  })

  it('ties the key to the server address, and asks for one only without an address', () => {
    // Read by the SDK, whose older versions drop both.
    const settings = PluginManifest.parse(manifest).contributes.settings
    expect(settings?.find((field) => field.key === 'serverUrl')).toMatchObject({ required: false, bindsCredential: true })
    expect(settings?.find((field) => field.key === 'apiKey')).toMatchObject({ type: 'secret', required: true, requiredUnless: 'serverUrl' })
  })
})
