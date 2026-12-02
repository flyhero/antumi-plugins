import { describe, expect, it } from 'vitest'
import { LinearClient } from './linear-client.js'

const signal = new AbortController().signal
describe('Linear comment synchronization', () => {
  it('reads GraphQL cursors until the baseline and preserves stable comment IDs', async () => {
    const rows = Array.from({ length: 125 }, (_, id) => ({ id: `id-${id}`, body: `comment ${id}`, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T01:00:00Z', user: { name: 'Ann' } }))
    const fetcher: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body))
      const offset = body.variables.after ? Number(body.variables.after) : 0
      return Response.json({ data: { issue: { identifier: 'A-1', url: 'https://linear.app/a/issue/A-1', comments: { nodes: rows.slice(offset, offset + 100), pageInfo: { hasNextPage: offset === 0, endCursor: offset === 0 ? '100' : null } } } } })
    }
    const client = new LinearClient('secret', fetcher)
    const options = { checkpoint: { createdAt: 0, ids: [] }, continuation: null }
    const first = await client.commentChanges('A-1', signal, options)
    expect(first.comments).toHaveLength(100)
    const second = await client.commentChanges('A-1', signal, { ...options, continuation: first.continuation })
    expect(second.comments).toHaveLength(25)
    expect(new Set([...first.comments, ...second.comments].map((comment) => comment.id)).size).toBe(125)
  })
  it('rejects a repeated GraphQL cursor instead of silently dropping comments', async () => {
    const fetcher: typeof fetch = async () => Response.json({ data: { issue: { identifier: 'A-1', url: 'https://linear.app/a/issue/A-1', comments: { nodes: [{ id: 'one', body: 'text', createdAt: '2026-11-01T00:00:00Z', user: null }], pageInfo: { hasNextPage: true, endCursor: 'repeated' } } } } })
    await expect(new LinearClient('secret', fetcher).commentChanges('A-1', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })).rejects.toThrow('pagination')
  })
  it('says who wrote each comment by the user id transitions reports, and which are bots', async () => {
    const ann = { id: 'user-ann', name: 'Ann', app: false }
    const rows = [
      { id: 'c1', body: 'human', createdAt: '2026-11-01T00:00:00Z', user: ann },
      { id: 'c2', body: 'integration', createdAt: '2026-11-01T00:01:00Z', user: null, botActor: { type: 'integration' } },
      { id: 'c3', body: 'app user', createdAt: '2026-11-01T00:02:00Z', user: { id: 'user-app', name: 'Triage', app: true } },
      { id: 'c4', body: 'deleted', createdAt: '2026-11-01T00:03:00Z', user: null },
      { id: 'c5', body: 'old shape', createdAt: '2026-11-01T00:04:00Z', user: { name: 'No id' } }
    ]
    const fetcher: typeof fetch = async (_input, init) => {
      const { query } = JSON.parse(String(init?.body))
      if (query.includes('AntumiWorkflow')) return Response.json({ data: { viewer: { id: ann.id, name: ann.name }, issue: { id: 'issue-uuid', identifier: 'A-1', state: { id: 's', name: 'Todo', type: 'unstarted' }, assignee: { id: ann.id, name: 'Ann' }, creator: { id: ann.id, name: 'Ann' }, team: { states: { nodes: [] } } } } })
      if (query.includes('AntumiComments')) return Response.json({ data: { issue: { identifier: 'A-1', url: 'https://linear.app/a/issue/A-1', comments: { nodes: rows, pageInfo: { hasNextPage: false, endCursor: null } } } } })
      return Response.json({ data: { issue: { identifier: 'A-1', title: 'T', url: 'https://linear.app/a/issue/A-1', updatedAt: '2026-11-01T00:00:00Z', priority: 0, priorityLabel: 'No priority', state: { name: 'Todo', type: 'unstarted' }, labels: { nodes: [] }, description: '', creator: null, assignee: null, comments: { nodes: rows } } } })
    }
    const client = new LinearClient('secret', fetcher)
    const expected = [{ authorId: 'user-ann' }, { bot: true }, { authorId: 'user-app', bot: true }, {}, {}]
    const shape = (comments: readonly { authorId?: string; bot?: boolean }[]) => comments.map(({ authorId, bot }) => ({ ...(authorId ? { authorId } : {}), ...(bot ? { bot } : {}) }))
    const paged = await client.commentChanges('A-1', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    const issue = await client.issue('A-1', signal)
    expect(shape(paged.comments)).toEqual(expected)
    expect(shape(issue.commentState?.comments ?? [])).toEqual(expected)
    const facts = await client.transitions('A-1', signal)
    expect(facts.viewer?.id).toBe(paged.comments[0]?.authorId)
    expect(facts.reporter).toEqual({ id: issue.commentState?.comments[0]?.authorId, name: 'Ann' })
  })
})
