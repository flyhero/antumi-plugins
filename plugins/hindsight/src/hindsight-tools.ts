import { pickText } from '@antumi/plugin-sdk'
import { recallMemories, reflect, retainMemory } from './hindsight-client.js'
import { cut, memoryLines } from './hindsight-memory.js'
import { hindsightCall, type HindsightContext } from './hindsight-settings.js'

// The most a tool may answer with (PLUGIN_TOOL_TEXT_LIMIT).
const ANSWER_LIMIT = 50_000
// An agent that asks can wait longer and read more than a message about to be sent.
const ASKED = { depth: 'full', maxTokens: 2000 } as const
const QUERY_LIMIT = 2000
const NOTED = 'A note an AI agent saved for the user, in the agent\'s words.'

type Args = Readonly<Record<string, unknown>>

const failed = (text: string) => ({ text, isError: true })
const argument = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const missing = (name: string, locale: string) => failed(pickText({ 'zh-CN': `要给出 ${name}`, en: `${name} is required` }, locale))

// They work on the bank as named even when each project has its own: a call says which conversation it
// is from, but not which project the messages there were kept under.
export function hindsightTools(fetcher: typeof fetch) {
  return {
    async hindsight_recall(args: Args, context: HindsightContext) {
      const query = argument(args.query)
      if (!query) return missing('query', context.locale)
      const lines = memoryLines(await recallMemories(hindsightCall(context, fetcher), cut(query, QUERY_LIMIT), ASKED), ANSWER_LIMIT)
      return lines.length ? lines.join('\n') : pickText({ 'zh-CN': '没有找到相关记忆', en: 'No related memories found' }, context.locale)
    },
    async hindsight_reflect(args: Args, context: HindsightContext) {
      const query = argument(args.query)
      if (!query) return missing('query', context.locale)
      return cut(await reflect(hindsightCall(context, fetcher), cut(query, QUERY_LIMIT)), ANSWER_LIMIT) || pickText({ 'zh-CN': 'Hindsight 没有给出回答', en: 'Hindsight gave no answer' }, context.locale)
    },
    async hindsight_retain(args: Args, context: HindsightContext) {
      if (context.settings.agentWrites !== true) return refusal(context.locale)
      const text = argument(args.text)
      if (!text) return missing('text', context.locale)
      await retainMemory(hindsightCall(context, fetcher), text, NOTED)
      return pickText({ 'zh-CN': '已交给 Hindsight 保存，提取完才能查到', en: 'Handed to Hindsight; it can be found once it has been extracted' }, context.locale)
    }
  }
}

function refusal(locale: string) {
  return failed(pickText({
    'zh-CN': '用户没有允许智能体添加记忆。如果确实需要，请用户在「设置 → 插件」的 Hindsight 设置里打开「允许智能体添加记忆」。',
    en: 'The user has not allowed agents to add memories. If it is needed, ask them to turn on "Let agents add memories" in the Hindsight plugin settings (Settings → Plugins).'
  }, locale))
}
