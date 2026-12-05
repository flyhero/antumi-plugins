import { describe, expect, it, vi } from 'vitest'
import { SourceIssue, MAX_SNAPSHOT_LENGTH } from '@antumi/plugin-sdk'
import { CnbClient } from './cnb-client.js'

const signal = () => new AbortController().signal
const row = (number = 1, extra: Record<string, unknown> = {}) => ({ number: String(number), title: `Issue ${number}`, state: 'open', updated_at: '2026-12-05T00:00:00Z', ...extra })
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/vnd.cnb.api+json' } })

function setup(...responses: Response[]) {
  const request = vi.fn<typeof globalThis.fetch>()
  for (const response of responses) request.mockResolvedValueOnce(response)
  return { client: new CnbClient('test-token-never-log', request), request }
}

describe('CNB API integration', () => {
  it('uses the cross-repository endpoint, documented query names and Bearer authentication', async () => {
    const { client, request } = setup(json([row(1, { repo: { path: 'group/repo' } })]))
    const items = await client.list({ scope: 'created', state: 'closed', labels: 'bug,feature' }, signal())
    expect(items[0]?.key).toBe('group/repo#1')
    expect(SourceIssue.safeParse(items[0]).success).toBe(true)
    const [address, options] = request.mock.calls[0] ?? []
    const url = new URL(String(address))
    expect(url.origin).toBe('https://api.cnb.cool')
    expect(url.pathname).toBe('/user/issues')
    expect(Object.fromEntries(url.searchParams)).toEqual({ filter: 'created', state: 'closed', labels: 'bug,feature', labels_operator: 'contains_any', order_by: '-updated_at', page_size: '100', page: '1' })
    expect(options?.headers).toEqual({ Authorization: 'Bearer test-token-never-log', Accept: 'application/vnd.cnb.api+json' })
    expect(options?.redirect).toBe('error')
    expect(options?.signal).toBeInstanceOf(AbortSignal)
  })
  it('skips a cross-repository issue whose repository path is invalid', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = setup(json([row(1, { repo: { path: 'bad path' } }), row(2, { repo: { path: 'group/repo' } })]))
    expect((await client.list({}, signal())).map((item) => item.key)).toEqual(['group/repo#2'])
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })
  it.each([['assigned', 'assignees'], ['created', 'authors']])('filters a selected repository by %s', async (scope, parameter) => {
    const { client, request } = setup(json({ username: 'alice' }), json([row()]))
    await client.list({ repository: 'group/sub/repo', scope }, signal())
    const url = new URL(String(request.mock.calls[1]?.[0]))
    expect(url.pathname).toBe('/group/sub/repo/-/issues')
    expect(url.searchParams.get(parameter)).toBe('alice')
    expect(url.searchParams.has('filter')).toBe(false)
  })
  it('lists all repository issues without an unnecessary account lookup', async () => {
    const { client, request } = setup(json([row()]))
    await client.list({ repository: 'group/repo', scope: 'all' }, signal())
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('paginates in batches of 100 and stops at the host limit of 200', async () => {
    const { client, request } = setup(
      json(Array.from({ length: 100 }, (_, i) => row(i + 1))),
      json(Array.from({ length: 100 }, (_, i) => row(i + 101)))
    )
    const items = await client.list({ repository: 'group/repo', scope: 'all' }, signal())
    expect(items).toHaveLength(200)
    expect(request).toHaveBeenCalledTimes(2)
    expect(new URL(String(request.mock.calls[1]?.[0])).searchParams.get('page')).toBe('2')
  })
  it('deduplicates issues when pages overlap', async () => {
    const { client } = setup(json(Array.from({ length: 100 }, () => row(1))), json([row(1), row(2)]))
    const items = await client.list({ repository: 'group/repo', scope: 'all' }, signal())
    expect(items.map((item) => item.key)).toEqual(['group/repo#1', 'group/repo#2'])
  })
  it('maps statuses, preserves priority and handles malformed dates and long titles', async () => {
    const { client } = setup(json([
      row(1, { title: 'x'.repeat(300), state: 'closed', priority: 'P1', updated_at: 'invalid' }),
      row(2, { state: 'future-state' })
    ]))
    const items = await client.list({ repository: 'group/repo', scope: 'all' }, signal())
    expect(items[0]).toMatchObject({ title: 'x'.repeat(200), statusCategory: 'done', priority: 'P1', updatedAt: null })
    expect(items[1]).toMatchObject({ statusCategory: 'unknown', priority: null })
  })
  it('rejects malformed issue replies without including the platform payload', async () => {
    const { client } = setup(json([{ body: 'private response body', number: 'invalid' }]))
    await expect(client.list({ repository: 'group/repo', scope: 'all' }, signal())).rejects.toMatchObject({ code: 'request-failed', message: 'CNB 返回了无法识别的数据' })
  })
  it('does not silently skip cross-repository issues with missing repository identities', async () => {
    const { client } = setup(json([row()]))
    await expect(client.list({}, signal())).rejects.toMatchObject({ code: 'request-failed' })
  })
  it.each([[401, 'auth-failed'], [403, 'forbidden'], [404, 'not-found'], [429, 'request-failed'], [500, 'request-failed']])('maps HTTP %s without leaking response contents', async (status, code) => {
    const { client } = setup(json({ errmsg: 'private test-token-never-log content' }, status))
    await expect(client.myself(signal())).rejects.toMatchObject({ code, message: expect.not.stringContaining('test-token-never-log') })
  })
  it('sanitizes transport and redirect errors', async () => {
    const { client, request } = setup()
    request.mockRejectedValue(new Error('redirect to attacker.example with test-token-never-log'))
    await expect(client.myself(signal())).rejects.toMatchObject({ code: 'request-failed', message: '无法连接 CNB，请检查网络后重试' })
    expect(request.mock.calls[0]?.[1]?.redirect).toBe('error')
  })
  it('rejects non-JSON responses', async () => {
    const { client } = setup(new Response('<html>gateway</html>'))
    await expect(client.myself(signal())).rejects.toMatchObject({ code: 'request-failed', message: 'CNB 未返回有效的 JSON 数据' })
  })
  it('rejects oversized responses announced by the server', async () => {
    const { client } = setup(new Response(null, { headers: { 'content-length': String(6 * 1024 * 1024) } }))
    await expect(client.myself(signal())).rejects.toMatchObject({ code: 'response-too-large' })
  })
  it('bounds streamed responses even without a content-length header', async () => {
    const { client } = setup(new Response('x'.repeat(5 * 1024 * 1024 + 1)))
    await expect(client.myself(signal())).rejects.toMatchObject({ code: 'response-too-large' })
  })
  it('honors an already cancelled operation before sending a request', async () => {
    const { client, request } = setup()
    const controller = new AbortController()
    const reason = new Error('cancelled by host')
    controller.abort(reason)
    await expect(client.myself(controller.signal)).rejects.toBe(reason)
    expect(request).not.toHaveBeenCalled()
  })
  it('cancels a request already in progress', async () => {
    const { client, request } = setup()
    request.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      const combined = options?.signal
      combined?.addEventListener('abort', () => reject(combined.reason), { once: true })
    }))
    const controller = new AbortController()
    const pending = client.myself(controller.signal)
    const reason = new Error('cancelled by host')
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
  })
  it('fetches Markdown and the latest 20 comments, presenting them chronologically', async () => {
    const { client, request } = setup(
      json(row(7, { title: 'Broken [login]', body: '## Steps\n\nCannot log in.', labels: [{ name: 'bug' }], author: { username: 'alice' } })),
      json([
        { id: '2', body: 'newest comment', author: { username: 'bob' }, created_at: '2026-12-05T01:00:00Z' },
        { id: '1', body: 'older comment', author: { username: 'alice' }, created_at: '2026-12-05T00:00:00Z' }
      ])
    )
    const detail = await client.detail('group/repo#7', signal())
    expect(detail.url).toBe('https://cnb.cool/group/repo/-/issues/7')
    expect(detail.markdown).toContain('## Steps\n\nCannot log in.')
    expect(detail.markdown).toContain('Broken \\[login\\]')
    expect(detail.markdown.indexOf('older comment')).toBeLessThan(detail.markdown.indexOf('newest comment'))
    const url = new URL(String(request.mock.calls[1]?.[0]))
    expect(url.pathname).toBe('/group/repo/-/issues/7/comments')
    expect(Object.fromEntries(url.searchParams)).toEqual({ sort: '-created', page: '1', page_size: '100' })
  })
  it('bounds the entire snapshot to the SDK limit and marks truncation', async () => {
    const { client } = setup(json(row(1, { body: 'x'.repeat(60_000) })), json([]))
    const detail = await client.detail('group/repo#1', signal())
    expect(detail.markdown).toHaveLength(MAX_SNAPSHOT_LENGTH)
    expect(detail.markdown).toContain('内容已截断')
  })
  it('rejects a detail response for the wrong issue', async () => {
    const { client, request } = setup(json(row(9)))
    await expect(client.detail('group/repo#1', signal())).rejects.toMatchObject({ code: 'request-failed' })
    expect(request).toHaveBeenCalledTimes(1)
  })
})
