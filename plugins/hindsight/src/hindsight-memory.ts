import { pickText } from '@antumi/plugin-sdk'
import { recallMemories, retainMemory } from './hindsight-client.js'
import { hindsightCall, maxTokens, type HindsightContext } from './hindsight-settings.js'

// Shorter messages ("ok", 「好的」) say too little to search by or to keep.
const MIN_LENGTH = 4
// How long recall takes grows with the query, and Antumi waits 5 seconds: on a 4-core server without a
// GPU, 300 characters over 300 memories took 2.3 s, 500 took 3.6 s (4.0 at worst), 1000 over 6 s.
const QUERY_LIMIT = 300
const TEXT_LIMIT = 4000
const SAID = 'A message the user wrote to an AI agent. "I" and "my" are the user, not the agent.'

type Message = { text: string; at?: number; project?: string }

export function hindsightMemory(fetcher: typeof fetch) {
  return {
    async recall({ text, at, project }: Message, context: HindsightContext) {
      const query = text.trim()
      if (query.length < MIN_LENGTH) return null
      const lines = memoryLines(await recallMemories(hindsightCall(context, fetcher, project), cut(query, QUERY_LIMIT), { depth: 'quick', maxTokens: maxTokens(context), at }), TEXT_LIMIT)
      if (!lines.length) return null
      const count = lines.length
      return {
        title: pickText({ 'zh-CN': `${count} 条记忆`, en: count === 1 ? '1 memory' : `${count} memories` }, context.locale),
        text: lines.join('\n')
      }
    },
    async remember({ text, at, project }: Message, context: HindsightContext) {
      const said = text.trim()
      if (context.settings.remember === false || said.length < MIN_LENGTH) return
      await retainMemory(hindsightCall(context, fetcher, project), said, SAID, at)
    }
  }
}

// One line per memory, as many as fit; a first one too long to fit at all is cut short.
export function memoryLines(found: readonly string[], limit: number): string[] {
  const lines: string[] = []
  let length = 0
  for (const each of found) {
    const memory = oneLine(each)
    if (!memory) continue
    const line = `- ${memory}`
    length += line.length + (lines.length ? 1 : 0)
    if (length > limit) {
      if (!lines.length) lines.push(cut(line, limit))
      break
    }
    lines.push(line)
  }
  return lines
}

const oneLine = (text: string) => text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ').trim()

// Never through the middle of a surrogate pair.
export const cut = (text: string, limit: number) => (text.length <= limit ? text : text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, ''))
