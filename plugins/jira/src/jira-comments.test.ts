import { describe, expect, it } from 'vitest'
import { JiraClient } from './jira-client.js'

const signal = new AbortController().signal
describe('Jira comment synchronization', () => {
  it('paginates comments, converts ADF, and preserves comment identity', async () => {
    const rows = Array.from({ length: 125 }, (_, id) => ({ id: String(id), author: { displayName: 'Ann' }, created: '2026-11-01T00:00:00Z', updated: '2026-11-01T01:00:00Z', body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: `comment ${id}` }] }] } }))
    const fetched: number[] = []
    const fetcher: typeof fetch = async (input) => {
      const url = new URL(String(input))
      const offset = Number(url.searchParams.get('startAt'))
      fetched.push(offset)
      return Response.json({ total: rows.length, comments: rows.slice(offset, offset + 100) })
    }
    const client = new JiraClient({ site: 'https://a.atlassian.net', email: 'a@a.test', token: 'secret' }, fetcher)
    const options = { checkpoint: { createdAt: 0, ids: [] }, continuation: null }
    const first = await client.commentChanges('A-1', signal, options)
    expect(fetched).toEqual([0, 100])
    expect(first.comments).toHaveLength(100)
    expect(first.comments[0]?.markdown).toContain('comment')
    expect(first.comments[0]?.url).toContain('focusedCommentId=')
    const second = await client.commentChanges('A-1', signal, { ...options, continuation: first.continuation })
    expect(second.comments).toHaveLength(25)
    expect(second.checkpoint.ids).toHaveLength(125)
  })

  it('says who wrote each comment by the accountId transitions reports, and which are apps', async () => {
    const ann = { accountId: '5b10ac8d82e05b22cc7d4ef5', displayName: 'Ann', accountType: 'atlassian' }
    const app = { accountId: '557058:aaaa', displayName: 'Automation for Jira', accountType: 'app' }
    const doc = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }] }
    const rows = [
      { id: '1', author: ann, created: '2026-11-01T00:00:00Z', body: doc },
      { id: '2', author: app, created: '2026-11-01T00:01:00Z', body: doc },
      { id: '3', author: { displayName: 'Server Sam' }, created: '2026-11-01T00:02:00Z', body: doc },
      { id: '4', created: '2026-11-01T00:03:00Z', body: doc }
    ]
    const fetcher: typeof fetch = async (input) => {
      const { pathname } = new URL(String(input))
      if (pathname.endsWith('/myself')) return Response.json({ accountId: ann.accountId, displayName: 'Ann' })
      if (pathname.endsWith('/transitions')) return Response.json({ transitions: [] })
      if (pathname.endsWith('/comment')) return Response.json({ total: rows.length, comments: [...rows].reverse() })
      return Response.json({ key: 'A-1', fields: { status: { id: '3', name: 'Doing', statusCategory: { key: 'indeterminate' } }, reporter: ann, description: null, attachment: [], project: { key: 'A', name: 'A' } } })
    }
    const client = new JiraClient({ site: 'https://a.atlassian.net', email: 'a@a.test', token: 'secret' }, fetcher)
    const options = { checkpoint: { createdAt: 0, ids: [] }, continuation: null }
    const expected = [{ authorId: ann.accountId }, { authorId: app.accountId, bot: true }, {}, {}]
    const shape = (comments: readonly { id: string; authorId?: string; bot?: boolean }[]) => [...comments].sort((a, b) => a.id.localeCompare(b.id)).map(({ authorId, bot }) => ({ ...(authorId ? { authorId } : {}), ...(bot ? { bot } : {}) }))
    const paged = await client.commentChanges('A-1', signal, options)
    const issue = await client.issue('A-1', signal)
    expect(shape(paged.comments)).toEqual(expected)
    expect(shape(issue.commentState?.comments ?? [])).toEqual(expected)
    const facts = await client.transitions('A-1', signal)
    expect(facts.viewer?.id).toBe(paged.comments.find((comment) => comment.id === '1')?.authorId)
    expect(facts.reporter?.id).toBe(issue.commentState?.comments.find((comment) => comment.id === '1')?.authorId)
  })

  it('lists the images pasted into a comment by attachment id, asking for attachments only when needed', async () => {
    const media = (alt: string) => ({ type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', id: 'uuid', alt } }] })
    const rows = [
      { id: '1', author: { displayName: 'Ann' }, created: '2026-11-01T00:00:00Z', body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see' }] }, media('shot.png'), media('spec.pdf')] } },
      { id: '2', author: { displayName: 'Bob' }, created: '2026-11-01T00:01:00Z', body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'plain' }] }] } }
    ]
    const asked: string[] = []
    const fetcher: typeof fetch = async (input) => {
      const url = new URL(String(input))
      asked.push(url.pathname)
      if (url.pathname.endsWith('/comment')) return Response.json({ total: rows.length, comments: rows })
      return Response.json({ fields: { attachment: [{ id: 10, filename: 'shot.png', mimeType: 'image/png', size: 100 }, { id: 11, filename: 'spec.pdf', mimeType: 'application/pdf', size: 100 }] } })
    }
    const client = new JiraClient({ site: 'https://a.atlassian.net', email: 'a@a.test', token: 'secret' }, fetcher)
    const page = await client.commentChanges('A-1', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    const pictured = page.comments.find((comment) => comment.id === '1')
    expect(pictured?.images).toEqual([{ id: '10', name: 'shot.png' }])
    expect(pictured?.markdown).toContain('（图片：shot.png）')
    expect(pictured?.markdown).toContain('（附件：spec.pdf）')
    expect(page.comments.find((comment) => comment.id === '2')?.images).toBeUndefined()
    expect(asked.filter((path) => path === '/rest/api/3/issue/A-1')).toHaveLength(1)

    asked.length = 0
    rows.splice(0, 1)
    await client.commentChanges('A-1', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    expect(asked).toEqual(['/rest/api/3/issue/A-1/comment'])
  })
})
