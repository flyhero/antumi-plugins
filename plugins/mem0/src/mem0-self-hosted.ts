import type { Mem0Api } from './mem0-api.js'

// The open-source REST server (server/ in mem0ai/mem0): no version in the paths, and no trailing
// slash, which it answers with 404. A key goes in X-API-Key; its Authorization takes only a
// dashboard session. It checks a key it is given even with authentication off, so none is sent
// unless one was filled in.
export function selfHostedApi(base: string, apiKey: string | undefined): Mem0Api {
  return {
    base,
    headers: apiKey ? { 'X-API-Key': apiKey } : {},
    // A top-level user_id also works, but the server marks it deprecated.
    search: (query, userId, topK) => ({ method: 'POST', path: '/search', body: { query, filters: { user_id: userId }, top_k: topK } }),
    // It has no field for when something was said, and dates a memory by its own clock.
    add: (text, userId, { at: _at, ...options }) => ({ method: 'POST', path: '/memories', body: { messages: [{ role: 'user', content: text }], user_id: userId, ...options } }),
    remove: (id) => ({ method: 'DELETE', path: `/memories/${encodeURIComponent(id)}` })
  }
}
