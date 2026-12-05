import { describe, expect, it, vi } from 'vitest'
import { SourceCommentPage, SourceTransitionOption } from '@antumi/plugin-sdk'
import { CnbClient } from './cnb-client.js'

const signal = () => new AbortController().signal
const time = Date.parse('2026-12-05T00:00:00Z')
const issue = (extra: Record<string, unknown> = {}) => ({ number: '1', title: 'Test issue', state: 'open', ...extra })
const note = (id: string, created = time, extra: Record<string, unknown> = {}) => ({ id, body: `Comment ${id}`, created_at: new Date(created).toISOString(), author: { username: 'alice', nickname: 'Alice' }, ...extra })
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
function setup(...responses: Response[]) {
  const request = vi.fn<typeof fetch>()
  for (const response of responses) request.mockResolvedValueOnce(response)
  return { request, client: new CnbClient('never-log-this-token', request) }
}

describe('custom CNB sites and queries', () => {
  it('keeps API requests and issue links on their separately configured bases', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(json([issue()]))
    const client = new CnbClient('test-token', request, { baseUrl: 'https://cnb.internal:8443/cnb', apiBaseUrl: 'https://api.internal/v1' })
    const result = await client.list({ repository: 'g/r', scope: 'all' }, signal())
    expect(String(request.mock.calls[0]?.[0])).toContain('https://api.internal/v1/g/r/-/issues?')
    expect(result[0]?.url).toBe('https://cnb.internal:8443/cnb/g/r/-/issues/1')
  })
  it('applies advanced query filters while retaining fixed pagination and update ordering', async () => {
    const { request, client } = setup(json([issue()]))
    await client.list({ repository: 'g/r', query: 'filter=all&state=closed&priority=P1&labels=bug&keyword=login+error' }, signal())
    const params = new URL(String(request.mock.calls[0]?.[0])).searchParams
    expect(Object.fromEntries(params)).toMatchObject({ state: 'closed', priority: 'P1', labels: 'bug', keyword: 'login error', page: '1', page_size: '100', order_by: '-updated_at' })
    expect(params.has('filter')).toBe(false)
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('honors an explicit author without adding an implicit current-user filter', async () => {
    const { request, client } = setup(json([]))
    await client.list({ repository: 'g/r', query: 'authors=bob' }, signal())
    const params = new URL(String(request.mock.calls[0]?.[0])).searchParams
    expect(params.get('authors')).toBe('bob')
    expect(params.has('assignees')).toBe(false)
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('CNB comment synchronization', () => {
  it('establishes a baseline with all identities at the timestamp boundary', async () => {
    const notes = Array.from({ length: 100 }, (_, i) => note(String(i + 1)))
    const { client } = setup(json(issue()), json(notes), json([note('101'), note('old', time - 1000)]))
    const detail = await client.detail('g/r#1', signal())
    expect(detail.commentState?.checkpoint.createdAt).toBe(time)
    expect(detail.commentState?.checkpoint.ids).toHaveLength(101)
    expect(detail.commentState?.comments).toHaveLength(20)
    expect(detail.commentState?.comments.every((comment) => comment.authorId === 'alice')).toBe(true)
    expect(detail.commentState?.comments.every((comment) => comment.createdAt === time)).toBe(true)
  })
  it('paginates more than 100 updates and freezes the boundary across new arrivals', async () => {
    let values = Array.from({ length: 101 }, (_, i) => note(String(i + 1)))
    const request = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const page = Number(new URL(String(url)).searchParams.get('page'))
      return json(values.slice((page - 1) * 100, page * 100))
    })
    const client = new CnbClient('token', request)
    const checkpoint = { createdAt: 0, ids: [] }
    const first = await client.comments('g/r#1', signal(), { checkpoint, continuation: null })
    expect(SourceCommentPage.safeParse(first).success).toBe(true)
    expect(first.comments).toHaveLength(100)
    expect(first.continuation).not.toBeNull()
    values = [note('new-arrival', time + 1000), ...values]
    const second = await client.comments('g/r#1', signal(), { checkpoint, continuation: first.continuation })
    expect(second.comments).toHaveLength(1)
    expect(second.comments[0]?.id).not.toBe('new-arrival')
    expect(second.continuation).toBeNull()
    expect(new Set([...first.comments, ...second.comments].map((item) => item.id)).size).toBe(101)
    const next = await client.comments('g/r#1', signal(), { checkpoint: second.checkpoint, continuation: null })
    expect(next.comments.map((item) => item.id)).toEqual(['new-arrival'])
  })
  it('preserves unseen comments at the same second and supplies author and NPC facts', async () => {
    const { client } = setup(json([note('seen'), note('new', time, { author: { username: 'npc-helper', is_npc: true }, updated_at: new Date(time + 1000).toISOString() })]))
    const result = await client.comments('g/r#1', signal(), { checkpoint: { createdAt: time, ids: ['seen'] }, continuation: null })
    expect(result.comments).toHaveLength(1)
    expect(result.comments[0]).toMatchObject({ id: 'new', authorId: 'npc-helper', bot: true, updatedAt: time + 1000 })
  })
  it('does not advance a checkpoint past a malformed comment date', async () => {
    const { client } = setup(json([note('broken', time, { created_at: 'invalid' })]))
    await expect(client.comments('g/r#1', signal(), { checkpoint: { createdAt: 0, ids: [] }, continuation: null })).rejects.toMatchObject({ code: 'request-failed' })
  })
  it('bounds comment content and rejects corrupt continuation tokens', async () => {
    const { client } = setup(json([note('long', time, { body: 'x'.repeat(60_000) })]), json([]))
    const result = await client.comments('g/r#1', signal(), { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    expect(result.comments[0]?.markdown).toHaveLength(50_000)
    expect(result.comments[0]?.truncated).toBe(true)
    await expect(client.comments('g/r#1', signal(), { checkpoint: { createdAt: 0, ids: [] }, continuation: 'not-json' })).rejects.toMatchObject({ code: 'request-failed' })
  })
})

describe('CNB issue writeback', () => {
  it('reports current state, valid moves and ownership facts', async () => {
    const { client } = setup(json(issue({ author: { username: 'reporter' }, assignees: [{ username: 'alice' }] })), json({ username: 'alice' }))
    const result = await client.transitions('g/r#1', signal())
    expect(result.options.every((option) => SourceTransitionOption.safeParse(option).success)).toBe(true)
    expect(result).toMatchObject({ status: 'open', viewer: { id: 'alice' }, assignees: [{ id: 'alice' }], reporter: { id: 'reporter' }, type: { id: 'issue' }, scope: { id: 'g/r' }, options: [{ id: 'closed', category: 'done' }] })
  })
  it.each([['closed', 'open', 'completed', 'done'], ['open', 'closed', 'reopened', 'todo']])('writes state %s together with its required reason', async (target, previous, reason, category) => {
    const { client, request } = setup(json(issue({ state: previous })), json(issue({ state: target })))
    await expect(client.transition('g/r#1', target ?? '', signal())).resolves.toEqual({ status: target, statusCategory: category })
    const options = request.mock.calls[1]?.[1]
    expect(options?.method).toBe('PATCH')
    expect(JSON.parse(String(options?.body))).toEqual({ state: target, state_reason: reason })
    expect(options?.headers).toMatchObject({ 'Content-Type': 'application/json', Authorization: 'Bearer never-log-this-token' })
    expect(options?.redirect).toBe('error')
  })
  it('does not write when the requested state is already current', async () => {
    const { client, request } = setup(json(issue({ state: 'closed' })))
    await client.transition('g/r#1', 'closed', signal())
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('does not write an issue whose current state is unrecognized', async () => {
    const { client, request } = setup(json(issue({ state: 'future-state' })))
    await expect(client.transition('g/r#1', 'closed', signal())).rejects.toMatchObject({ code: 'request-failed' })
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('rejects unknown transitions before making a request and verifies changed identity', async () => {
    const { client, request } = setup(json(issue()), json(issue({ number: '99', state: 'closed' })))
    await expect(client.transition('g/r#1', 'delete', signal())).rejects.toMatchObject({ code: 'request-failed' })
    expect(request).not.toHaveBeenCalled()
    await expect(client.transition('g/r#1', 'closed', signal())).rejects.toMatchObject({ code: 'request-failed' })
  })
  it('posts original Markdown with deduplicated mentions by username', async () => {
    const { client, request } = setup(json(issue()), json({ id: 'created-note' }, 201))
    await expect(client.comment('g/r#1', '**Done**\n\nDetails', [{ id: 'bob', name: 'Bob' }, { id: 'bob', name: 'Bob' }], signal())).resolves.toEqual({ id: 'created-note', url: 'https://cnb.cool/g/r/-/issues/1' })
    const options = request.mock.calls[1]?.[1]
    expect(options?.method).toBe('POST')
    expect(JSON.parse(String(options?.body))).toEqual({ body: '@bob\n\n**Done**\n\nDetails' })
  })
  it('validates mention usernames and the complete posted length before network access', async () => {
    const { client, request } = setup()
    await expect(client.comment('g/r#1', 'hi', [{ id: 'bob\n@eve', name: 'Bob' }], signal())).rejects.toThrow()
    await expect(client.comment('g/r#1', 'x'.repeat(20_000), [{ id: 'bob', name: 'Bob' }], signal())).rejects.toThrow()
    await expect(client.comment('g/r#1', '  ', [], signal())).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
  it('reports write permissions and never automatically retries an uncertain POST', async () => {
    const denied = setup(json(issue()), json({ private: 'never-log-this-token' }, 403))
    await expect(denied.client.comment('g/r#1', 'hello', [], signal())).rejects.toMatchObject({ code: 'forbidden', message: expect.not.stringContaining('never-log-this-token') })
    const { client, request } = setup(json(issue()))
    request.mockRejectedValueOnce(new Error('private never-log-this-token transport error'))
    await expect(client.comment('g/r#1', 'hello', [], signal())).rejects.toMatchObject({ code: 'request-failed', message: expect.not.stringContaining('never-log-this-token') })
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls.filter((call) => call[1]?.method === 'POST')).toHaveLength(1)
  })
})
