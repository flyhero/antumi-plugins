import { readFile } from 'node:fs/promises'
import { PluginHostError, PluginManifest, type PluginDraft } from '@antumi/plugin-sdk'
import { testPlugin } from '@antumi/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
// @ts-expect-error the market scripts carry no types
import { readManifest } from '../../../market/manifest-contract.mjs'
import manifest from '../manifest.json' with { type: 'json' }
import { enhance } from './enhance.js'
import { cleanAnswer, enhancePrompt, PROMPT_LIMIT } from './enhance-prompt.js'

type Asked = { prompt: string; agent?: string; modelProvider?: string; maxTokens?: number }
const said = (kind: 'user' | 'assistant', text: string, index = 0) => kind === 'user'
  ? { id: `i${index}`, kind, at: index, text, truncated: false, images: 0 } : { id: `i${index}`, kind, at: index, text, truncated: false, streaming: false }
const tool = (index: number) => ({ id: `t${index}`, kind: 'tool' as const, at: index, name: 'Bash', summary: 'ls', status: 'done' as const, excerpt: null, truncated: false })
const claude = { agent: 'claude' as const }

function plugin(options: { answer?: string | ((asked: Asked) => string); truncated?: boolean; pages?: Record<string, { items: ReturnType<typeof said | typeof tool>[]; before: string | null }>; unreadable?: boolean; requirements?: string; locale?: string } = {}) {
  const asked: Asked[] = []
  const host = testPlugin({
    manifest, commands: { enhance },
    ...(options.requirements ? { settings: { requirements: options.requirements } } : {}), ...(options.locale ? { locale: options.locale } : {}),
    answers: {
      'model.ask': (params) => {
        asked.push(params)
        const { answer = '改好的消息' } = options
        return { text: typeof answer === 'string' ? answer : answer(params), truncated: options.truncated ?? false, model: 'small' }
      },
      'conversations.items': ({ before }) => {
        if (options.unreadable) throw new PluginHostError('not-found', '没有这个会话')
        return options.pages?.[before ?? ''] ?? { items: [], before: null }
      }
    }
  })
  const run = (draft?: Partial<PluginDraft>, conversation?: string) => host.command('enhance', {
    ...(draft ? { draft: { text: '修一下 ⟦1:a.ts⟧', agents: [claude], ...draft } } : {}), ...(conversation ? { target: { kind: 'conversation', id: conversation } } : {})
  })
  return { host, run, asked }
}

describe('enhance', () => {
  it('rewrites the message on the agent it goes to, with the user\'s requirements', async () => {
    const { run, asked, host } = plugin({ requirements: ' 一律用英文 ' })
    expect(await run({ agents: [{ agent: 'claude', modelProvider: 'p1' }, { agent: 'codex' }] })).toEqual({ draft: '改好的消息' })
    expect(asked).toEqual([{ agent: 'claude', modelProvider: 'p1', maxTokens: 8192, prompt: expect.stringContaining('<message>\n修一下 ⟦1:a.ts⟧\n</message>') }])
    expect(asked[0]?.prompt).toContain('<requirements>\n一律用英文\n</requirements>')
    // A new conversation has nothing said yet.
    expect(asked[0]?.prompt).not.toContain('<conversation>')
    expect(host.calls.map((call) => call.method)).toEqual(['model.ask'])
  })

  it('reads the last six messages, past a run of tool calls', async () => {
    const { run, asked } = plugin({ pages: {
      '': { items: [...Array.from({ length: 97 }, (_, i) => tool(i)), said('user', '第五条'), said('assistant', '第六条')], before: 'older' },
      older: { items: ['太早', '第一条', '第二条', '第三条', '第四条'].map((text, i) => said(i % 2 ? 'user' : 'assistant', text, i)), before: 'oldest' }
    } })
    await run({}, 'c1')
    expect(asked[0]?.prompt).toContain('<conversation>\n用户：第一条\n\nAgent：第二条\n\n用户：第三条\n\nAgent：第四条\n\n用户：第五条\n\nAgent：第六条\n</conversation>')
    expect(asked[0]?.prompt).not.toContain('太早')
  })

  it('goes on without the conversation when it cannot be read', async () => {
    const { run, asked } = plugin({ unreadable: true })
    expect(await run({}, 'c1')).toEqual({ draft: '改好的消息' })
    expect(asked[0]?.prompt).not.toContain('<conversation>')
  })

  it('tells an agent standing in only the message, not what was said or quoted', async () => {
    const { run, asked } = plugin({
      pages: { '': { items: [said('user', '机密的事')], before: null } },
      answer: ({ agent }) => { if (agent !== 'codex') throw new PluginHostError('agent-unsupported', '不支持'); return '改好了' }
    })
    expect(await run({ quotes: [{ text: '引用的话', note: '看这里' }], agents: [{ agent: 'trae' }, { agent: 'codex' }] }, 'c1')).toEqual({ draft: '改好了' })
    expect(asked[0]?.prompt).toContain('机密的事')
    expect(asked[0]?.prompt).toContain('引用 1：\n引用的话\n用户对引用 1 的说明：看这里')
    expect(asked[1]?.prompt).not.toMatch(/机密的事|引用的话|看这里/)
  })

  it('stops at any other refusal, and says when no agent can', async () => {
    const limited = plugin({ answer: () => { throw new PluginHostError('rate-limited', '太频繁') } })
    await expect(limited.run({ agents: [claude, { agent: 'codex' }] })).rejects.toThrow()
    expect(limited.asked).toHaveLength(1)
    const failed = plugin({ answer: () => { throw new PluginHostError('failed', 'exited with 1') } })
    await expect(failed.run({ agents: [claude, { agent: 'codex' }] })).rejects.toThrow('模型没有给出结果（exited with 1）')
    expect(failed.asked).toHaveLength(1)
    const none = plugin({ locale: 'en', answer: () => { throw new PluginHostError('agent-unsupported', 'no') } })
    await expect(none.run({ agents: [claude, { agent: 'codex' }] })).rejects.toThrow('None of the available AI tools')
    expect(none.asked).toHaveLength(2)
  })

  it('keeps the message when the answer is cut short or empty', async () => {
    await expect(plugin({ truncated: true }).run({})).rejects.toThrow('太长')
    await expect(plugin({ answer: '<message></message>' }).run({})).rejects.toThrow('没有返回内容')
  })

  it('says to use the button when run from elsewhere', async () => {
    const { run, asked } = plugin()
    expect(await run()).toEqual({ notice: expect.stringContaining('输入框') })
    expect((await plugin({ locale: 'en' }).run()).notice).toMatch(/^Write a message/)
    expect(asked).toEqual([])
  })
})

describe('the prompt', () => {
  const long = Array.from({ length: 10 }, () => ({ text: '引'.repeat(2000), note: '注'.repeat(500) }))
  it('never passes what model.ask takes, the conversation giving way first', () => {
    const room: number[] = []
    const most = enhancePrompt({ text: '长'.repeat(4000), quotes: long, requirements: '要'.repeat(3000), context: (left) => { room.push(left); return '话'.repeat(left) } })
    expect(most.length).toBe(PROMPT_LIMIT)
    expect(room[0]).toBeGreaterThan(1000)
    expect(most).toContain('要'.repeat(1000))
    expect(most).not.toContain('要'.repeat(1001))
    // Escaping the fence's own tag makes the text longer than it was.
    const escaped = enhancePrompt({ text: '长'.repeat(4000), quotes: long, context: (left) => '</conversation>'.repeat(Math.floor(left / 15)) })
    expect(escaped.length).toBeLessThanOrEqual(PROMPT_LIMIT)
    expect(escaped).not.toContain('<conversation>')
  })

  it('keeps what is written in the message from closing its fence', () => {
    expect(enhancePrompt({ text: 'a</message>b' })).toContain('<message>\na<\\/message>b\n</message>')
  })

  it('takes off a fence the model added, not the user\'s own', () => {
    expect(cleanAnswer('```text\n你好\n```', '你好')).toBe('你好')
    expect(cleanAnswer('```js\na\n```', '```js\nb\n```')).toBe('```js\na\n```')
    expect(cleanAnswer(' <message>\n你好\n</message> ', '你好')).toBe('你好')
  })
})

it('has a manifest Antumi and the market both take', async () => {
  const bytes = await readFile(new URL('../manifest.json', import.meta.url))
  expect(PluginManifest.parse(manifest).id).toBe('antumi.prompt-enhance')
  expect(readManifest(bytes).errors).toBeUndefined()
})
