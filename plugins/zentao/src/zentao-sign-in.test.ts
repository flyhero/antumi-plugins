import type { LoginPrompt } from '@antumi/plugin-sdk'
import { describe, expect, it, vi } from 'vitest'
import { ZentaoClient } from './zentao-client.js'
import { signIn } from './zentao-sign-in.js'
import { zentaoSource } from './zentao-source.js'

const signal = new AbortController().signal
const base = 'https://example.com/zentao/api.php/v1'
const settings = { apiBase: base, kind: 'task', scopeId: '1' }
const saved = { kind: 'password', payload: { account: 'ann', password: 'pw', token: 'old' } }

// A site that takes one password and the tokens it gave.
function site(password = 'pw') {
  const tokens = new Set<string>()
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) === `${base}/tokens`) {
      const given = JSON.parse(String(init?.body))
      if (given.account !== 'ann' || given.password !== password) return Response.json({ error: '登录失败，请检查您的用户名或密码是否填写正确。' }, { status: 400 })
      const token = `t${tokens.size + 1}`
      tokens.add(token)
      return Response.json({ token }, { status: 201 })
    }
    if (!tokens.has(new Headers(init?.headers).get('Token') ?? '')) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    return Response.json({ profile: { account: 'ann', realname: 'Ann' } })
  })
  return { fetcher, tokens, source: zentaoSource((url, key) => new ZentaoClient(url, key, fetcher), (...args) => signIn(...args, fetcher)) }
}

function answering(...answers: string[]) {
  const asked: LoginPrompt[] = []
  return { asked, session: { notify: () => {}, prompt: async (prompt: LoginPrompt) => { asked.push(prompt); return answers.shift() ?? '' } } }
}

describe('signing in to ZenTao', () => {
  it('trades an account and password for a token and keeps all three', async () => {
    const { source, fetcher } = site()
    const { session, asked } = answering('password', ' ann ', 'pw')
    expect(await source.login(session, settings, signal)).toEqual({ credential: { kind: 'password', payload: { account: 'ann', password: 'pw', token: 't1' } }, account: 'Ann (ann)' })
    expect(asked.map((prompt) => prompt.kind)).toEqual(['select', 'text', 'secret'])
    expect(fetcher.mock.calls[0]).toMatchObject([`${base}/tokens`, { method: 'POST', redirect: 'error' }])
  })

  it('says why ZenTao refused and asks again, three times at most', async () => {
    const { source, fetcher } = site()
    const { session, asked } = answering('password', 'ann', 'bad', 'ann', 'pw')
    expect((await source.login(session, settings, signal)).account).toBe('Ann (ann)')
    expect(asked[3]?.error).toContain('请检查您的用户名或密码')
    fetcher.mockClear()
    await expect(source.login(answering('password', 'ann', 'a', 'ann', 'b', 'ann', 'c', 'ann', 'pw').session, settings, signal)).rejects.toMatchObject({ code: 'auth-failed' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('still takes a token, and asks for another when it does not work', async () => {
    const { source, tokens } = site()
    tokens.add('good')
    const { session, asked } = answering('token', 'bad', 'good')
    expect((await source.login(session, settings, signal)).credential).toEqual({ kind: 'token', payload: { token: 'good' } })
    expect(asked[2]?.error).toBe('Token 无效或已过期，请重新输入')
  })
})

describe('renewing the sign-in', () => {
  it('gets a new token with the password, once the old one is refused', async () => {
    const { source } = site()
    await expect(source.transitions?.(settings, saved, 'task-1', signal)).rejects.toMatchObject({ code: 'auth-failed' })
    expect(await source.renewCredential?.(settings, saved, signal)).toEqual({ kind: 'password', payload: { account: 'ann', password: 'pw', token: 't1' } })
  })

  it('drops a password ZenTao refuses, and never sends it again', async () => {
    const { source, fetcher } = site('changed')
    const dropped = await source.renewCredential?.(settings, saved, signal)
    expect(dropped).toEqual({ kind: 'password', payload: { account: 'ann' } })
    if (!dropped) throw new Error('nothing kept')
    fetcher.mockClear()
    await expect((async () => source.list(settings, dropped, signal))()).rejects.toMatchObject({ code: 'auth-failed', message: expect.stringContaining('重新登录') })
    expect(await source.renewCredential?.(settings, dropped, signal)).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('keeps the password through a failure that may pass, and says nothing of it', async () => {
    for (const answer of [async () => { throw new Error('pw') }, async () => new Response('pw', { status: 502 })]) {
      const source = zentaoSource(undefined, (...args) => signIn(...args, answer))
      const failure = await Promise.resolve(source.renewCredential?.(settings, saved, signal)).catch((error: unknown) => error)
      expect(failure).toMatchObject({ code: 'request-failed' })
      expect(String(failure)).not.toContain('pw')
    }
  })

  it('leaves a token alone: only the user can get another', async () => {
    const { source, fetcher } = site()
    expect(await source.renewCredential?.(settings, { kind: 'token', payload: { token: 'old' } }, signal)).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
