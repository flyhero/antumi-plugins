import type { Mem0Api } from './mem0-api.js'

// The hosted Mem0 Platform.
export function cloudApi(apiKey: string): Mem0Api {
  return {
    base: 'https://api.mem0.ai',
    headers: { Authorization: `Token ${apiKey}` },
    search: (query, userId, topK) => ({ method: 'POST', path: '/v3/memories/search/', body: { query, filters: { user_id: userId }, top_k: topK } }),
    add: (text, userId, options) => ({ method: 'POST', path: '/v3/memories/add/', body: { messages: [{ role: 'user', content: text }], user_id: userId, ...options } }),
    remove: (id) => ({ method: 'DELETE', path: `/v1/memories/${encodeURIComponent(id)}/` })
  }
}
