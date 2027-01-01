import { describe, expect, it, vi } from 'vitest'
import { ZentaoClient } from './zentao-client.js'
import { normalizeApiBase, zentaoSource } from './zentao-source.js'

const signal = new AbortController().signal
const base = 'https://example.com/zentao/api.php/v1'
const row = { id: 12, name: 'Fix login', status: 'doing', pri: 2, assignedTo: { account: 'ann', realname: 'Ann' }, desc: '<p>Reproduce <strong>this</strong></p>', lastEditedDate: '2026-10-22T08:00:00Z' }

describe('ZenTao source', () => {
  it('validates the API URL and keeps deployment subdirectories', () => {
    expect(normalizeApiBase(` ${base}/ `)).toBe(base)
    for (const url of ['file:///api.php/v1', 'https://user:secret@example.com/api.php/v1', `${base}?token=secret`, 'https://example.com/api.php/v2']) expect(() => normalizeApiBase(url)).toThrow()
    const source = zentaoSource()
    expect(source.normalizeSettings({ apiBase: base, scopeId: ' 42 ' })).toEqual({ apiBase: base, kind: 'task', scopeId: '42', assignee: '@me', state: 'active' })
    expect(source.normalizeSettings({ apiBase: base, kind: 'task', scopeId: '  ' })).toEqual({ apiBase: base, kind: 'task', scopeId: '', assignee: '@me', state: 'active' })
    expect(() => source.normalizeSettings({ apiBase: base, scopeId: '../42' })).toThrow()
    expect(() => source.normalizeSettings({ apiBase: base, kind: 'bug', scopeId: '' })).toThrow(/产品 ID/)
    expect(() => source.normalizeSettings({ apiBase: base, kind: 'task', scopeId: 'x' })).toThrow(/执行 ID/)
    expect(source.normalizeKey?.(' BUG-12 ')).toBe('bug-12')
    expect(() => source.normalizeKey?.('12')).toThrow()
  })

  it('validates a token against the configured site before saving it', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ profile: { account: 'ann', realname: 'Ann' } }))
    const source = zentaoSource((url, key) => new ZentaoClient(url, key, fetcher))
    const result = await source.login({ prompt: async ({ kind }) => kind === 'select' ? 'token' : ' token ', notify: () => {} }, { apiBase: base }, signal)
    expect(result).toEqual({ credential: { kind: 'token', payload: { token: 'token' } }, account: 'Ann (ann)' })
    expect(fetcher.mock.calls[0]).toMatchObject([`${base}/user`, { headers: { Token: 'token' }, redirect: 'error' }])
  })

  it('asks ZenTao for my tasks instead of paging the whole execution', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ profile: { account: 'ann' } }))
      // A multi-person task comes back with assignedTo blanked; ZenTao already matched it to me.
      .mockResolvedValueOnce(Response.json({ page: 1, limit: 100, total: 3, tasks: [row, { ...row, id: 2, status: 'closed' }, { ...row, id: 3, assignedTo: '' }] }))
    const issues = await new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '42', assignee: '@me', state: 'active' }, signal)
    expect(issues.map((issue) => issue.key).sort()).toEqual(['task-12', 'task-3'])
    expect(issues.find((issue) => issue.key === 'task-12')).toMatchObject({ priority: 'P2', statusCategory: 'doing', url: 'https://example.com/zentao/index.php?m=task&f=view&taskID=12' })
    expect(fetcher.mock.calls[1]?.[0]).toBe(`${base}/executions/42/tasks?page=1&limit=100&order=id_desc&status=assignedtome`)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('syncs my tasks from every visible execution when no execution ID is set', async () => {
    const urls: string[] = []
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
      if (url.startsWith(`${base}/executions?`)) return Response.json({ page: 1, limit: 100, total: 6, executions: [
        { id: 42, status: 'doing' }, { id: 43, status: 'wait' }, { id: 44, status: 'closed' }, { id: 45, status: 'suspended' }, { id: 46, status: 'cancel' }, { id: 47, status: 'doing', deleted: true }
      ] })
      if (url.startsWith(`${base}/executions/42/tasks?`)) return Response.json({ page: 1, limit: 100, total: 1, tasks: [row] })
      if (url.startsWith(`${base}/executions/43/tasks?`)) return Response.json({ page: 1, limit: 100, total: 2, tasks: [{ ...row, id: 13, status: 'wait' }, { ...row, id: 14, status: 'closed' }] })
      throw new Error(`unexpected ${url}`)
    })
    const issues = await new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)
    expect(issues.map((issue) => issue.key).sort()).toEqual(['task-12', 'task-13'])
    expect(urls).toContain(`${base}/executions?page=1&limit=100&status=undone`)
    expect(urls).toContain(`${base}/executions/42/tasks?page=1&limit=100&order=id_desc&status=assignedtome`)
    expect(urls).toContain(`${base}/executions/43/tasks?page=1&limit=100&order=id_desc&status=assignedtome`)
    for (const id of [44, 45, 46, 47]) expect(urls.some((url) => url.includes(`/executions/${id}/tasks`))).toBe(false)
    expect(urls.some((url) => url.includes('/projects/'))).toBe(false)
  })

  it('pages executions and includes closed ones when state is all and nobody is assigned', async () => {
    const urls: string[] = []
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('/executions?page=1&limit=100')) return Response.json({ page: 1, limit: 1, total: 2, executions: [{ id: 42, status: 'closed' }] })
      if (url.includes('/executions?page=2&limit=100')) return Response.json({ page: 2, limit: 1, total: 2, executions: [{ id: 43, status: 'suspended' }] })
      if (url.startsWith(`${base}/executions/42/tasks?`)) return Response.json({ page: 1, limit: 100, total: 1, tasks: [row] })
      if (url.startsWith(`${base}/executions/43/tasks?`)) return Response.json({ page: 1, limit: 100, total: 1, tasks: [{ ...row, id: 13, assignedTo: 'bob' }] })
      throw new Error(`unexpected ${url}`)
    })
    const issues = await new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '', state: 'all' }, signal)
    expect(issues.map((issue) => issue.key).sort()).toEqual(['task-12', 'task-13'])
    expect(urls).toContain(`${base}/executions?page=1&limit=100&status=all`)
    expect(urls).toContain(`${base}/executions/42/tasks?page=1&limit=100&order=id_desc`)
    expect(urls).toContain(`${base}/executions/43/tasks?page=1&limit=100&order=id_desc`)
    expect(urls.some((url) => url.endsWith('/user'))).toBe(false)
  })

  it('skips a failed execution but keeps the rest, and fails when every execution fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = String(input)
        if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
        if (url.startsWith(`${base}/executions?`)) return Response.json({ page: 1, limit: 100, total: 3, executions: [{ id: 42, status: 'doing' }, { id: 43, status: 'doing' }, { id: 44, status: 'doing' }] })
        if (url.startsWith(`${base}/executions/42/tasks?`)) return new Response('', { status: 403 })
        if (url.startsWith(`${base}/executions/43/tasks?`)) return new Response('', { status: 404 })
        if (url.startsWith(`${base}/executions/44/tasks?`)) return Response.json({ page: 1, limit: 100, total: 1, tasks: [{ ...row, id: 44 }] })
        throw new Error(`unexpected ${url}`)
      })
      const issues = await new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)
      expect(issues.map((issue) => issue.key)).toEqual(['task-44'])

      const refused = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = String(input)
        if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
        if (url.startsWith(`${base}/executions?`)) return Response.json({ page: 1, limit: 100, total: 2, executions: [{ id: 42, status: 'doing' }, { id: 43, status: 'doing' }] })
        if (url.includes('/tasks?')) return new Response('', { status: 403 })
        throw new Error(`unexpected ${url}`)
      })
      await expect(new ZentaoClient(base, 'token', refused).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)).rejects.toMatchObject({ code: 'forbidden' })
    } finally { logged.mockRestore() }
  })

  it('keeps the newest 200 tasks across executions instead of stopping at the first 200 found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
      if (url.startsWith(`${base}/executions?`)) return Response.json({ page: 1, limit: 100, total: 5, executions: [42, 43, 44, 45, 46].map((id) => ({ id, status: 'doing' })) })
      const match = /\/executions\/(\d+)\/tasks\?/.exec(url)
      if (!match) throw new Error(`unexpected ${url}`)
      const id = Number(match[1])
      if (id === 46) return Response.json({ page: 1, limit: 100, total: 1, tasks: [{ ...row, id: 9999, lastEditedDate: '2026-12-31T00:00:00Z' }] })
      const tasks = Array.from({ length: 60 }, (_, index) => ({ ...row, id: id * 1000 + index, lastEditedDate: '2026-10-01T00:00:00Z' }))
      return Response.json({ page: 1, limit: 100, total: tasks.length, tasks })
    })
    const issues = await new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)
    expect(issues).toHaveLength(200)
    expect(issues[0]?.key).toBe('task-9999')
    expect(issues.some((issue) => issue.key === 'task-9999')).toBe(true)
  })

  it('aborts sibling execution requests after a fatal failure', async () => {
    let aborted = false
    const fetcher = vi.fn<typeof fetch>().mockImplementation((input, init) => {
      const url = String(input)
      if (url.endsWith('/user')) return Promise.resolve(Response.json({ profile: { account: 'ann' } }))
      if (url.startsWith(`${base}/executions?`)) return Promise.resolve(Response.json({ page: 1, limit: 100, total: 2, executions: [{ id: 42, status: 'doing' }, { id: 43, status: 'doing' }] }))
      if (url.startsWith(`${base}/executions/42/tasks?`)) return Promise.resolve(new Response('', { status: 401 }))
      if (url.startsWith(`${base}/executions/43/tasks?`)) return new Promise<Response>((_resolve, reject) => {
        const stop = () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')) }
        if (init?.signal?.aborted) stop()
        else init?.signal?.addEventListener('abort', stop, { once: true })
      })
      return Promise.reject(new Error(`unexpected ${url}`))
    })
    await expect(new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)).rejects.toMatchObject({ code: 'auth-failed' })
    expect(aborted).toBe(true)
  })

  it('aborts in-flight execution requests when the list budget runs out', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      let requestSignal: AbortSignal | null | undefined
      let abortReason: unknown
      const fetcher = vi.fn<typeof fetch>().mockImplementation((input, init) => {
        const url = String(input)
        if (url.endsWith('/user')) return Promise.resolve(Response.json({ profile: { account: 'ann' } }))
        if (url.startsWith(`${base}/executions?`)) return Promise.resolve(Response.json({ page: 1, limit: 100, total: 1, executions: [{ id: 42, status: 'doing' }] }))
        if (url.startsWith(`${base}/executions/42/tasks?`)) {
          requestSignal = init?.signal
          return new Promise<Response>((_resolve, reject) => {
            const stop = () => { abortReason = requestSignal?.reason; reject(new DOMException('Aborted', 'AbortError')) }
            if (requestSignal?.aborted) stop()
            else requestSignal?.addEventListener('abort', stop, { once: true })
          })
        }
        return Promise.reject(new Error(`unexpected ${url}`))
      })
      const pending = expect(new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)).rejects.toMatchObject({ code: 'bad-query' })
      await vi.advanceTimersByTimeAsync(15_000)
      await pending
      expect(requestSignal?.aborted).toBe(true)
      expect(abortReason).toMatchObject({ code: 'bad-query' })
    } finally { vi.useRealTimers() }
  })

  it('fails the list instead of returning part of it when the budget aborts a slow sibling request', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      let slowSignal: AbortSignal | null | undefined
      const fetcher = vi.fn<typeof fetch>().mockImplementation((input, init) => {
        const url = String(input)
        if (url.endsWith('/user')) return Promise.resolve(Response.json({ profile: { account: 'ann' } }))
        if (url.startsWith(`${base}/executions?`)) return Promise.resolve(Response.json({ page: 1, limit: 100, total: 2, executions: [{ id: 42, status: 'doing' }, { id: 43, status: 'doing' }] }))
        if (url.startsWith(`${base}/executions/42/tasks?`)) return Promise.resolve(Response.json({ page: 1, limit: 100, total: 1, tasks: [{ ...row, id: 12 }] }))
        if (url.startsWith(`${base}/executions/43/tasks?`)) {
          slowSignal = init?.signal
          return new Promise<Response>((_resolve, reject) => slowSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }))
        }
        return Promise.reject(new Error(`unexpected ${url}`))
      })
      const pending = expect(new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)).rejects.toMatchObject({ code: 'bad-query' })
      await vi.advanceTimersByTimeAsync(15_000)
      await pending
      expect(slowSignal?.aborted).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('does not merge tasks from an execution that fails on a later page', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = String(input)
        if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
        if (url.startsWith(`${base}/executions?`)) return Response.json({ page: 1, limit: 100, total: 2, executions: [{ id: 42, status: 'doing' }, { id: 43, status: 'doing' }] })
        if (url.includes('/executions/42/tasks?page=1')) return Response.json({ page: 1, limit: 1, total: 2, tasks: [{ ...row, id: 12 }] })
        if (url.includes('/executions/42/tasks?page=2')) return new Response('', { status: 404 })
        if (url.includes('/executions/43/tasks?page=1')) return Response.json({ page: 1, limit: 100, total: 1, tasks: [{ ...row, id: 44 }] })
        throw new Error(`unexpected ${url}`)
      })
      const issues = await new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)
      expect(issues.map((issue) => issue.key)).toEqual(['task-44'])
    } finally { logged.mockRestore() }
  })

  it('fails the whole list on a transient failure so Antumi keeps the previous inbox', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = String(input)
        if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
        if (url.startsWith(`${base}/executions?`)) return Response.json({ page: 1, limit: 100, total: 2, executions: [{ id: 42, status: 'doing' }, { id: 43, status: 'doing' }] })
        if (url.startsWith(`${base}/executions/42/tasks?`)) return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('terminated')) } }), { status: 200 })
        if (url.startsWith(`${base}/executions/43/tasks?`)) return Response.json({ page: 1, limit: 100, total: 1, tasks: [{ ...row, id: 44 }] })
        throw new Error(`unexpected ${url}`)
      })
      await expect(new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)).rejects.toMatchObject({ code: 'request-failed' })
    } finally { logged.mockRestore() }
  })

  it('keeps the newer duplicate task version regardless of response order', async () => {
    const run = async (delayId: number) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = String(input)
        if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
        if (url.startsWith(`${base}/executions?`)) return Response.json({ page: 1, limit: 100, total: 2, executions: [{ id: 42, status: 'doing' }, { id: 43, status: 'doing' }] })
        const id = /\/executions\/(\d+)\/tasks\?/.exec(url)?.[1]
        if (id === String(delayId)) await new Promise((resolve) => setTimeout(resolve, 5))
        const issueRow = id === '42'
          ? { ...row, id: 77, name: 'old', lastEditedDate: '2026-10-01T00:00:00Z' }
          : { ...row, id: 77, name: 'new', lastEditedDate: '2026-12-01T00:00:00Z' }
        return Response.json({ page: 1, limit: 100, total: 1, tasks: [issueRow] })
      })
      return new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)
    }
    for (const delayId of [42, 43]) {
      const issues = await run(delayId)
      expect(issues).toHaveLength(1)
      expect(issues[0]).toMatchObject({ key: 'task-77', title: 'new', updatedAt: Date.parse('2026-12-01T00:00:00Z') })
    }
  })

  it('rejects repeated execution pages without progress', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
      if (url.startsWith(`${base}/executions?page=1&limit=100`)) return Response.json({ page: 1, limit: 1, total: 2, executions: [{ id: 42, status: 'doing' }] })
      if (url.startsWith(`${base}/executions?page=2&limit=100`)) return Response.json({ page: 2, limit: 1, total: 2, executions: [{ id: 42, status: 'doing' }] })
      throw new Error(`unexpected ${url}`)
    })
    await expect(new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)).rejects.toMatchObject({ code: 'bad-query' })
    expect(fetcher.mock.calls.some((call) => String(call[0]).includes('/tasks?'))).toBe(false)
  })

  it('stops after 20 execution pages without requesting tasks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
      if (url.startsWith(`${base}/executions?`)) {
        const page = Number(new URL(url).searchParams.get('page'))
        return Response.json({ page, limit: 100, total: 2_100, executions: [{ id: page, status: 'doing' }] })
      }
      throw new Error(`unexpected ${url}`)
    })
    await expect(new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)).rejects.toMatchObject({ code: 'bad-query' })
    expect(fetcher.mock.calls.some((call) => String(call[0]).includes('/tasks?'))).toBe(false)
    expect(fetcher.mock.calls.length).toBe(21)
  })

  it('treats empty execution and task pages as valid empty results', async () => {
    const noExecutions = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
      if (url.startsWith(`${base}/executions?`)) return Response.json({ page: 1, limit: 100, total: 0, executions: [] })
      throw new Error(`unexpected ${url}`)
    })
    expect(await new ZentaoClient(base, 'token', noExecutions).list('task', { scopeId: '', assignee: '@me', state: 'active' }, signal)).toEqual([])
    const noTasks = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/user')) return Response.json({ profile: { account: 'ann' } })
      if (url.startsWith(`${base}/executions/42/tasks?`)) return Response.json({ page: 1, limit: 100, total: 0, tasks: [] })
      throw new Error(`unexpected ${url}`)
    })
    expect(await new ZentaoClient(base, 'token', noTasks).list('task', { scopeId: '42', assignee: '@me', state: 'active' }, signal)).toEqual([])
  })

  it('pages unfinished tasks of another account and filters the assignee locally', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ profile: { account: 'ann' } }))
      .mockResolvedValueOnce(Response.json({ page: 1, limit: 1, total: 2, tasks: [row] }))
      .mockResolvedValueOnce(Response.json({ page: 2, limit: 1, total: 2, tasks: [{ ...row, id: 2, assignedTo: 'bob' }] }))
    const issues = await new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '42', assignee: 'bob', state: 'active' }, signal)
    expect(issues).toMatchObject([{ key: 'task-2' }])
    expect(fetcher.mock.calls[1]?.[0]).toBe(`${base}/executions/42/tasks?page=1&limit=100&order=id_desc&status=undone`)
    const everyone = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ page: 1, limit: 100, total: 1, tasks: [row] }))
    await new ZentaoClient(base, 'token', everyone).list('task', { scopeId: '42', assignee: '', state: 'all' }, signal)
    expect(everyone.mock.calls[0]?.[0]).toBe(`${base}/executions/42/tasks?page=1&limit=100&order=id_desc`)
  })

  it('says the scope is too large before Antumi times the list out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
        vi.setSystemTime(Date.now() + 8_000)
        const page = Number(new URL(String(url)).searchParams.get('page'))
        return Response.json({ page, limit: 100, total: 18_314, tasks: [{ ...row, id: page, assignedTo: 'bob' }] })
      })
      await expect(new ZentaoClient(base, 'token', fetcher).list('task', { scopeId: '42', assignee: '', state: 'all' }, signal)).rejects.toMatchObject({ code: 'bad-query', message: expect.stringContaining('@me') })
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('reports a refused read as missing permission', async () => {
    const refused = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: 'Access not allowed' }))
    await expect(new ZentaoClient(base, 'token', refused).list('bug', { scopeId: '7' }, signal)).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('权限') })
    const forbidden = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 403 }))
    await expect(new ZentaoClient(base, 'token', forbidden).list('bug', { scopeId: '7' }, signal)).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('权限') })
  })

  it('maps bugs and stories to separate namespaces and excludes deleted items', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ page: 1, limit: 100, total: 2, bugs: [{ ...row, status: 'resolved' }, { ...row, id: 13, deleted: true }] }))
      .mockResolvedValueOnce(Response.json({ page: 1, limit: 100, total: 1, stories: [{ ...row, status: 'active' }] }))
    const client = new ZentaoClient(base, 'token', fetcher)
    expect(await client.list('bug', { scopeId: '7', state: 'all' }, signal)).toMatchObject([{ key: 'bug-12', statusCategory: 'done' }])
    expect(await client.list('story', { scopeId: '7' }, signal)).toMatchObject([{ key: 'story-12', type: '需求' }])
  })

  it('accepts stories whose parent field is a list', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ page: 1, limit: 100, total: 1, stories: [{ ...row, status: 'active', parent: [] }] }))
    expect(await new ZentaoClient(base, 'token', fetcher).list('story', { scopeId: '7', state: 'all' }, signal)).toMatchObject([{ key: 'story-12' }])
  })

  it('says each item\'s type and the execution or product it is in, when ZenTao gives it', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ page: 1, limit: 100, total: 2, tasks: [{ ...row, execution: 42 }, { ...row, id: 13 }] }))
      .mockResolvedValueOnce(Response.json({ page: 1, limit: 100, total: 1, bugs: [{ ...row, status: 'active', product: 7, execution: 0 }] }))
      .mockResolvedValueOnce(Response.json({ ...row, status: 'active', product: 7, productName: 'App' }))
    const client = new ZentaoClient(base, 'token', fetcher)
    const tasks = await client.list('task', { scopeId: '42', assignee: '', state: 'all' }, signal)
    expect(tasks.find((issue) => issue.key === 'task-12')).toMatchObject({ type: '任务', typeId: 'task', scope: { id: '42', name: '42' } })
    expect(tasks.find((issue) => issue.key === 'task-13')).toMatchObject({ typeId: 'task' })
    expect(tasks.find((issue) => issue.key === 'task-13')).not.toHaveProperty('scope')
    expect(await client.list('bug', { scopeId: '7', state: 'all' }, signal)).toMatchObject([{ type: 'Bug', typeId: 'bug', scope: { id: '7', name: '7' } }])
    expect(await client.issue('story', '12', signal)).toMatchObject({ type: '需求', typeId: 'story', scope: { id: '7', name: 'App' } })
  })

  it('converts descriptions, acceptance criteria and available action comments to Markdown', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ...row, spec: '<h2>Requirement</h2><p>Hello</p>', verify: '<ul><li>Works</li></ul>',
      actions: [{ actor: 'Bob', comment: '<p>Confirmed</p>', date: '2026-10-22T00:00:00Z' }]
    }))
    const issue = await new ZentaoClient(base, 'token', fetcher).issue('story', '12', signal)
    expect(issue.markdown).toContain('## Requirement')
    expect(issue.markdown).toContain('验收标准')
    expect(issue.markdown).toContain('Confirmed')
    expect(issue.markdown).not.toContain('<p>')
  })

  it('reports expired tokens and does not include response bodies in errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('secret-token', { status: 401 }))
    await expect(new ZentaoClient(base, 'key', fetcher).profile(signal)).rejects.toMatchObject({ code: 'auth-failed' })
    const malformed = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Login</html>'))
    await expect(new ZentaoClient(base, 'key', malformed).profile(signal)).rejects.toMatchObject({ code: 'request-failed' })
  })

  it('rejects oversized replies and mismatched details', async () => {
    const large = vi.fn<typeof fetch>().mockResolvedValue(new Response('x', { headers: { 'content-length': '9999999' } }))
    await expect(new ZentaoClient(base, 'key', large).profile(signal)).rejects.toMatchObject({ code: 'response-too-large' })
    const mismatch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(row))
    await expect(new ZentaoClient(base, 'key', mismatch).issue('task', '13', signal)).rejects.toMatchObject({ code: 'request-failed' })
  })
})
