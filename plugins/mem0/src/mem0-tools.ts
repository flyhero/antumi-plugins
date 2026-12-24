import { pickText } from '@antumi/plugin-sdk'
import { addMemory, deleteMemory, searchMemories } from './mem0-client.js'
import { cut, oneLine } from './mem0-memory.js'
import { mem0Call, topK, userId, type Mem0Context } from './mem0-settings.js'

// The most a tool may answer with (PLUGIN_TOOL_TEXT_LIMIT).
const ANSWER_LIMIT = 50_000
const ID = /^[A-Za-z0-9-]{1,64}$/

type Args = Readonly<Record<string, unknown>>

const failed = (text: string) => ({ text, isError: true })
const argument = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

export function mem0Tools(fetcher: typeof fetch) {
  return {
    async mem0_search(args: Args, context: Mem0Context) {
      const query = argument(args.query)
      if (!query) return failed(pickText({ 'zh-CN': '要给出 query', en: 'query is required' }, context.locale))
      const limit = typeof args.limit === 'number' && Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 20) : topK(context)
      const found = await searchMemories(mem0Call(context, fetcher), cut(query, 2000), userId(context), limit)
      if (!found.length) return pickText({ 'zh-CN': '没有找到相关记忆', en: 'No related memories found' }, context.locale)
      return cut(found.map((each) => `- [${each.id}] ${oneLine(each.memory)}`).join('\n'), ANSWER_LIMIT)
    },
    async mem0_add(args: Args, context: Mem0Context) {
      if (context.settings.agentWrites !== true) return refusal(context.locale)
      const text = argument(args.text)
      if (!text) return failed(pickText({ 'zh-CN': '要给出 text', en: 'text is required' }, context.locale))
      await addMemory(mem0Call(context, fetcher), text, userId(context), { infer: false })
      return pickText({ 'zh-CN': '已添加到记忆库', en: 'Added to the memory store' }, context.locale)
    },
    async mem0_delete(args: Args, context: Mem0Context) {
      if (context.settings.agentWrites !== true) return refusal(context.locale)
      const id = argument(args.id)
      if (!ID.test(id)) return failed(pickText({ 'zh-CN': 'id 要用 mem0_search 返回的记忆 id', en: 'id must be a memory id returned by mem0_search' }, context.locale))
      return await deleteMemory(mem0Call(context, fetcher), id)
        ? pickText({ 'zh-CN': '已删除这条记忆', en: 'Memory deleted' }, context.locale)
        : failed(pickText({ 'zh-CN': '没有这条记忆', en: 'There is no memory by that id' }, context.locale))
    }
  }
}

function refusal(locale: string) {
  return failed(pickText({
    'zh-CN': '用户没有允许智能体添加和删除记忆。如果确实需要，请用户在「设置 → 插件」的 Mem0 设置里打开「允许智能体添加和删除记忆」。',
    en: 'The user has not allowed agents to add or delete memories. If it is needed, ask them to turn on "Let agents add and delete memories" in the Mem0 plugin settings (Settings → Plugins).'
  }, locale))
}
