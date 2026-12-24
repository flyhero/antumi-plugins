import { pickText, PluginError, PluginHostError, type PluginCommandHandler } from '@antumi/plugin-sdk'
import { latestSaid, saidWithin, type Said } from './conversation-context.js'
import { cleanAnswer, enhancePrompt } from './enhance-prompt.js'

// An answer can be 8000 characters.
const MAX_TOKENS = 8192

export const enhance: PluginCommandHandler = async (args, { host, settings, locale }) => {
  const say = (zh: string, en: string) => pickText({ 'zh-CN': zh, en }, locale)
  const draft = args?.draft
  if (!draft) return { notice: say('请先在输入框里写好消息，再点它旁边的「增强提示词」。', 'Write a message in the input first, then use Enhance prompt beside it.') }
  const requirements = typeof settings.requirements === 'string' ? settings.requirements : ''
  const conversation = args.target?.kind === 'conversation' ? args.target.id : null
  for (const [index, asked] of draft.agents.entries()) {
    // What was said, and quoted from it, goes only where the message itself does, not to an agent standing in.
    const own = index === 0
    const said: Said[] = own && conversation ? await latestSaid(host, conversation) : []
    const prompt = enhancePrompt({ text: draft.text, requirements, ...(own ? { quotes: draft.quotes, context: (room) => saidWithin(said, room) } : {}) })
    try {
      const answer = await host.call('model.ask', { ...asked, prompt, maxTokens: MAX_TOKENS })
      if (answer.truncated) throw new PluginError(say('改写后的内容太长，没有改动。', 'The rewritten message is too long, so nothing was changed.'))
      const text = cleanAnswer(answer.text, draft.text)
      if (!text) throw new PluginError(say('模型没有返回内容，请再试一次。', 'The model returned nothing. Try again.'))
      return { draft: text }
    } catch (error) {
      if (!(error instanceof PluginHostError)) throw error
      // What an agent's own command or a provider said, which alone tells the user little.
      if (error.code === 'failed') throw new PluginError(say(`模型没有给出结果（${error.message}）`, `The model gave no answer (${error.message})`))
      if (error.code !== 'agent-unsupported') throw error
    }
  }
  throw new PluginError(say('可用的 AI 工具都不支持增强提示词。', 'None of the available AI tools can enhance a prompt.'))
}
