import { describe, expect, it } from 'vitest'
import { GitLabClient } from './gitlab-client.js'
import { gitlabProvider } from './gitlab-provider.js'

const signal = new AbortController().signal
const base = 'https://gitlab.example.com'
const created = '2026-11-01T00:00:00.000Z'
const issueUrl = `${base}/a/b/-/issues/1`
const row = { iid: 1, title: 'Issue', state: 'opened', web_url: issueUrl, user_notes_count: 125, references: { full: 'a/b#1' } }
const notes = Array.from({ length: 125 }, (_, index) => ({ id: index + 1, body: `comment ${index + 1}`, created_at: created, updated_at: created, author: { id: 5, username: 'ann' }, system: false }))
// GitLab answers newest first when asked for sort=desc.
const newestFirst = [...notes].reverse()

function paged(rows: unknown[]): typeof fetch {
  return async (input) => {
    const url = new URL(String(input))
    if (!url.pathname.endsWith('/notes')) return Response.json(row)
    expect(url.searchParams.get('sort')).toBe('desc')
    const page = Number(url.searchParams.get('page'))
    return Response.json(rows.slice((page - 1) * 100, page * 100))
  }
}

describe('GitLab comment synchronization', () => {
  it('keeps stable ids and catches up more than twenty comments across API and plugin pages', async () => {
    const client = new GitLabClient(base, { token: 'secret' }, paged(newestFirst))
    const first = await client.commentChanges('a/b#1', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    expect(first.comments).toHaveLength(100)
    expect(first.comments[0]).toMatchObject({ id: '1', url: `${issueUrl}#note_1`, author: 'ann', authorId: '5' })
    const second = await client.commentChanges('a/b#1', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: first.continuation })
    expect(second.comments).toHaveLength(25)
    expect(second.continuation).toBeNull()
    const next = await client.commentChanges('a/b#1', signal, { checkpoint: second.checkpoint, continuation: null })
    expect(next.comments).toEqual([])
    expect(new Set([...first.comments, ...second.comments].map((comment) => comment.id)).size).toBe(125)
  })

  it('stops paging once it reaches the checkpoint, and leaves system notes out', async () => {
    const timed = Array.from({ length: 250 }, (_, index) => ({
      id: index + 1, body: index % 2 ? 'added ~bug label' : `comment ${index + 1}`, system: index % 2 === 1,
      created_at: new Date(Date.parse(created) + index * 60_000).toISOString(), author: { id: 5, username: 'ann' }
    })).reverse()
    const pages: string[] = []
    const client = new GitLabClient(base, { token: 'secret' }, async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/notes')) pages.push(url.searchParams.get('page') ?? '')
      return paged(timed)(input)
    })
    const checkpoint = { createdAt: Date.parse(created) + 220 * 60_000, ids: ['221'] }
    const page = await client.commentChanges('a/b#1', signal, { checkpoint, continuation: null })
    expect(pages).toEqual(['1'])
    expect(page.comments.map((comment) => comment.id)).toEqual(['223', '225', '227', '229', '231', '233', '235', '237', '239', '241', '243', '245', '247', '249'])
  })

  it('includes the full same-time identity boundary in the initial snapshot', async () => {
    const issue = await new GitLabClient(base, { token: 'secret' }, paged(newestFirst)).issue('a/b#1', signal)
    expect(issue.comments).toHaveLength(20)
    expect(issue.commentState?.comments).toHaveLength(20)
    expect(issue.commentState?.checkpoint.ids).toHaveLength(125)
  })

  it('leaves the comment baseline out rather than give an incomplete one', async () => {
    const system = Array.from({ length: 1100 }, (_, index) => ({ id: index + 1, body: 'changed the description', system: true, created_at: created, author: { id: 5, username: 'ann' } }))
    const issue = await new GitLabClient(base, { token: 'secret' }, paged(system)).issue('a/b#1', signal)
    expect(issue.comments).toEqual([])
    expect(issue.commentState).toBeUndefined()
  })

  it('says who wrote each comment by the numeric id transitions reports, and which are bots', async () => {
    const written = [
      { id: 5, body: 'no id', created_at: created, author: { username: 'bob' } },
      { id: 4, body: 'ghost', created_at: created, author: null },
      { id: 3, body: 'project token', created_at: created, author: { id: 99, username: 'project_42_bot_3f2a9c1d' } },
      { id: 2, body: 'service account', created_at: created, author: { id: 98, username: 'renovate', bot: true } },
      { id: 1, body: 'human', created_at: created, author: { id: 11, username: 'ann' } }
    ]
    const fetcher: typeof fetch = async (input) => {
      const { pathname } = new URL(String(input))
      if (pathname === '/api/v4/user') return Response.json({ id: 11, username: 'ann' })
      if (pathname.endsWith('/notes')) return Response.json(written)
      return Response.json({ ...row, user_notes_count: written.length, author: { id: 11, username: 'ann' }, assignees: [] })
    }
    const client = new GitLabClient(base, { token: 'secret' }, fetcher)
    const facts = await client.transitions('a/b#1', signal)
    const expected = [{ authorId: '11' }, { authorId: '98', bot: true }, { authorId: '99', bot: true }, {}, {}]
    const issue = await client.issue('a/b#1', signal)
    const paged = await client.commentChanges('a/b#1', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    for (const comments of [issue.commentState?.comments ?? [], paged.comments]) {
      expect(comments.map(({ authorId, bot }) => ({ ...(authorId ? { authorId } : {}), ...(bot ? { bot } : {}) }))).toEqual(expected)
    }
    expect(facts.viewer?.id).toBe(issue.commentState?.comments[0]?.authorId)
    expect(facts.reporter?.id).toBe(paged.comments[0]?.authorId)
  })

  it('lists comment images by stable id and reads the note again when delivering one', async () => {
    const secret = 'e347c11f3d02db441cb670dd122b111d'
    const body = `![Screenshot](/uploads/${secret}/shot.png)`
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])
    const fetched: { url: URL; headers: Headers }[] = []
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      fetched.push({ url, headers: new Headers(init?.headers) })
      if (url.pathname.includes('/uploads/')) return new Response(png, { headers: { 'content-type': 'application/octet-stream' } })
      const comment = { id: 42, body, created_at: created, author: { id: 5, username: 'ann' }, noteable_iid: 1 }
      if (url.pathname.endsWith('/notes/42')) return Response.json(comment)
      if (url.pathname.endsWith('/notes')) return Response.json([comment])
      return Response.json({ ...row, user_notes_count: 1, description: body })
    }
    const client = new GitLabClient(base, { token: 'secret' }, fetcher)
    const issue = await client.issue('a/b#1', signal)
    expect(issue.images).toHaveLength(1)
    expect(issue.body).toBe(`![Screenshot](${base}/a/b/uploads/${secret}/shot.png)`)
    const initialRef = issue.commentState?.comments[0]?.images?.[0]
    expect(initialRef?.id).toMatch(/^42:[0-9a-f]{64}$/)
    expect(issue.commentState?.comments[0]?.markdown).toContain(`${base}/a/b/uploads/`)
    const updates = await client.commentChanges('a/b#1', signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    expect(updates.comments[0]?.images?.[0]).toEqual(initialRef)
    const id = initialRef?.id
    if (!id) throw new Error('no image reference')
    const provider = gitlabProvider(() => client)
    const image = await provider.image({ baseUrl: base }, { kind: 'token', payload: { token: 'secret' } }, 'a/b#1', id, signal)
    expect(image).toEqual({ name: 'Screenshot', bytes: Buffer.from(png) })
    expect(fetched.at(-2)?.url.pathname).toBe('/api/v4/projects/a%2Fb/issues/1/notes/42')
    expect(fetched.at(-1)?.url.href).toBe(`${base}/api/v4/projects/a%2Fb/uploads/${secret}/shot.png`)
  })

  it('refuses images from another issue and removed images before downloading', async () => {
    let iid = 2
    const calls: string[] = []
    const client = new GitLabClient(base, { token: 'secret' }, async (input) => {
      calls.push(String(input))
      return Response.json({ id: 42, body: 'The image was removed.', noteable_iid: iid })
    })
    const id = `42:${'a'.repeat(64)}`
    await expect(client.commentImage('a/b#1', id, signal)).rejects.toMatchObject({ code: 'not-found' })
    iid = 1
    await expect(client.commentImage('a/b#1', id, signal)).rejects.toMatchObject({ code: 'not-found' })
    expect(calls.every((url) => url === `${base}/api/v4/projects/a%2Fb/issues/1/notes/42`)).toBe(true)
    await expect(client.commentImage('a/b#1', 'https://evil.test/secret', signal)).rejects.toMatchObject({ code: 'not-found' })
    expect(calls).toHaveLength(2)
  })
})
