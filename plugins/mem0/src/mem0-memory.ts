import { pickText } from '@antumi/plugin-sdk'
import { addMemory, searchMemories, type Memory } from './mem0-client.js'
import { mem0Call, topK, userId, type Mem0Context } from './mem0-settings.js'

// Shorter messages ("ok", 「好的」) say too little to search by or to keep.
const MIN_LENGTH = 4
const QUERY_LIMIT = 2000
const TEXT_LIMIT = 4000

export function mem0Memory(fetcher: typeof fetch) {
  return {
    async recall({ text }: { text: string }, context: Mem0Context) {
      const query = text.trim()
      if (query.length < MIN_LENGTH) return null
      const lines = memoryLines(await searchMemories(mem0Call(context, fetcher), cut(query, QUERY_LIMIT), userId(context), topK(context)))
      if (!lines.length) return null
      const count = lines.length
      return {
        title: pickText({ 'zh-CN': `${count} 条记忆`, en: count === 1 ? '1 memory' : `${count} memories` }, context.locale),
        text: lines.join('\n')
      }
    },
    async remember({ text, at }: { text: string; at?: number }, context: Mem0Context) {
      const said = text.trim()
      if (context.settings.remember === false || said.length < MIN_LENGTH) return
      await addMemory(mem0Call(context, fetcher), said, userId(context), { at })
    }
  }
}

// One line per memory, as many as fit; a first one too long to fit at all is cut short.
function memoryLines(found: readonly Memory[]): string[] {
  const lines: string[] = []
  let length = 0
  for (const each of found) {
    const memory = oneLine(each.memory)
    if (!memory) continue
    const line = `- ${memory}`
    length += line.length + (lines.length ? 1 : 0)
    if (length > TEXT_LIMIT) {
      if (!lines.length) lines.push(cut(line, TEXT_LIMIT))
      break
    }
    lines.push(line)
  }
  return lines
}

export const oneLine = (text: string) => text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ').trim()

// Never through the middle of a surrogate pair.
export const cut = (text: string, limit: number) => (text.length <= limit ? text : text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, ''))
