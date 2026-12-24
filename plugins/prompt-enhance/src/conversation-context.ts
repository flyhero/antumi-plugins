import { PluginHostError, type PluginHostClient } from '@antumi/plugin-sdk'

// Enough of the conversation to tell what "it" or "the second one" is, and no more: this is sent
// with every request.
const MESSAGES = 6
const CONTEXT_CHARS = 6000
const MESSAGE_CHARS = 2000
// A long run of tool calls can stand between two messages.
const PAGES = 3

export type Said = { who: '用户' | 'Agent'; text: string }

// The last messages, oldest first; none where the conversation cannot be read.
export async function latestSaid(host: PluginHostClient, id: string): Promise<Said[]> {
  const said: Said[] = []
  let before: string | undefined
  try {
    for (let page = 0; page < PAGES && said.length < MESSAGES; page++) {
      const answer = await host.call('conversations.items', { id, limit: 100, ...(before ? { before } : {}) })
      said.unshift(...answer.items.flatMap((item): Said[] => (item.kind === 'user' || item.kind === 'assistant') && item.text.trim() ? [{ who: item.kind === 'user' ? '用户' : 'Agent', text: item.text.trim() }] : []))
      if (!answer.before) break
      before = answer.before
    }
  } catch (error) {
    if (!(error instanceof PluginHostError)) throw error
  }
  return said.slice(-MESSAGES)
}

// The newest messages within the budget, each keeping its end, where a reply concludes.
export function saidWithin(said: readonly Said[], room: number): string {
  const kept: string[] = []
  let left = Math.min(CONTEXT_CHARS, room)
  for (const { who, text } of [...said].reverse()) {
    // Its name, the ellipsis and the blank line between two.
    const most = Math.min(left - 10, MESSAGE_CHARS)
    if (most <= 0) break
    const line = `${who}：${text.length > most ? `…${text.slice(-most)}` : text}`
    kept.unshift(line)
    left -= line.length + 2
  }
  return kept.join('\n\n')
}
