import { describe, expect, it, vi } from 'vitest'
import { SourceError, type LoginSession } from '@antumi/plugin-sdk'
import { CnbClient } from './cnb-client.js'
import { cnbSource } from './cnb-source.js'
import { normalizeSettings } from './cnb-settings.js'

const site = { baseUrl: 'https://cnb.cool', apiBaseUrl: 'https://api.cnb.cool' }

const signal = () => new AbortController().signal
function setup() {
  const client = new CnbClient('test-token')
  const myself = vi.spyOn(client, 'myself').mockResolvedValue({ username: 'alice' })
  const connect = vi.fn(() => client)
  const session: LoginSession = { prompt: vi.fn(async () => ' test-token '), notify: vi.fn() }
  return { source: cnbSource(connect), client, myself, connect, session }
}

describe('CNB source lifecycle', () => {
  it('validates the token before returning the account and credential', async () => {
    const { source, myself, connect, session } = setup()
    const controller = new AbortController()
    await expect(source.login(session, {}, controller.signal)).resolves.toEqual({ credential: { kind: 'token', payload: { token: 'test-token', ...site } }, account: 'alice' })
    expect(connect).toHaveBeenCalledWith('test-token', normalizeSettings({}))
    expect(myself).toHaveBeenCalledWith(controller.signal)
    expect(session.prompt).toHaveBeenCalledWith(expect.objectContaining({ kind: 'secret', hint: expect.stringContaining('repo-notes:r') }))
  })
  it('re-prompts after an invalid token, then stops after three attempts', async () => {
    const { source, myself, session } = setup()
    myself.mockRejectedValue(new SourceError('auth-failed', 'invalid token'))
    await expect(source.login(session, {}, signal())).rejects.toMatchObject({ code: 'auth-failed' })
    expect(session.prompt).toHaveBeenCalledTimes(3)
  })
  it('rejects empty tokens without sending them to CNB', async () => {
    const { source, connect, session } = setup()
    vi.mocked(session.prompt).mockResolvedValue('   ')
    await expect(source.login(session, {}, signal())).rejects.toMatchObject({ code: 'auth-failed' })
    expect(connect).not.toHaveBeenCalled()
  })
  it('surfaces insufficient permissions without retrying the same credentials', async () => {
    const { source, myself, session } = setup()
    myself.mockRejectedValue(new SourceError('forbidden', 'missing account-profile:r'))
    await expect(source.login(session, {}, signal())).rejects.toMatchObject({ code: 'forbidden' })
    expect(session.prompt).toHaveBeenCalledTimes(1)
  })
  it('reads only the declared environment credential', () => {
    const { source } = setup()
    expect(source.envCredential?.({ ANTUMI_CNB_TOKEN: ' token ', OTHER_TOKEN: 'ignored' })).toEqual({ kind: 'token', payload: { token: 'token', ...site } })
    expect(source.envCredential?.({ OTHER_TOKEN: 'ignored' })).toBeNull()
  })
  it('rejects a missing credential before touching the network', async () => {
    const { source, connect } = setup()
    await expect(async () => source.list({}, { kind: 'token', payload: {} }, signal())).rejects.toMatchObject({ code: 'not-configured' })
    expect(connect).not.toHaveBeenCalled()
  })
  it('normalizes settings on list calls and keeps the supplied cancellation signal', async () => {
    const { source, client } = setup()
    const list = vi.spyOn(client, 'list').mockResolvedValue([])
    const controller = new AbortController()
    await source.list({}, { kind: 'token', payload: { token: 'test-token' } }, controller.signal)
    expect(list).toHaveBeenCalledWith(normalizeSettings({}), controller.signal)
  })
  it('binds login to both web and API addresses and uses that site to create a token', async () => {
    const { source, session, connect } = setup()
    const settings = { baseUrl: 'https://cnb.internal', apiBaseUrl: 'https://cnb.internal/api' }
    const result = await source.login(session, settings, signal())
    expect(result.credential.payload).toEqual({ token: 'test-token', ...settings })
    expect(connect).toHaveBeenCalledWith('test-token', normalizeSettings(settings))
    expect(session.prompt).toHaveBeenCalledWith(expect.objectContaining({ link: expect.objectContaining({ url: 'https://cnb.internal/profile/token' }) }))
  })
  it.each(['baseUrl', 'apiBaseUrl'])('never sends a saved token after changing %s', async (key) => {
    const { source, connect } = setup()
    await expect(async () => source.list({ [key]: 'https://other.internal' }, { kind: 'token', payload: { token: 'test-token', ...site } }, signal())).rejects.toMatchObject({ code: 'not-configured' })
    expect(connect).not.toHaveBeenCalled()
  })
  it('allows environment credentials only at their declared site', async () => {
    const { source, client } = setup()
    const list = vi.spyOn(client, 'list').mockResolvedValue([])
    const settings = { baseUrl: 'http://cnb.internal', apiBaseUrl: 'http://cnb.internal/api' }
    const credential = source.envCredential?.({ ANTUMI_CNB_TOKEN: 'test-token', ANTUMI_CNB_BASE_URL: settings.baseUrl, ANTUMI_CNB_API_BASE_URL: settings.apiBaseUrl })
    expect(credential).toBeTruthy()
    if (!credential) throw new Error('Missing test credential')
    await source.list(settings, credential, signal())
    expect(list).toHaveBeenCalled()
  })
  it('wires comments and writeback to the API with the host cancellation signal', async () => {
    const { source, client } = setup()
    const comments = vi.spyOn(client, 'comments').mockResolvedValue({ comments: [], continuation: null, checkpoint: { createdAt: 0, ids: [] } })
    const transitions = vi.spyOn(client, 'transitions').mockResolvedValue({ status: 'open', statusCategory: 'todo', options: [] })
    const transition = vi.spyOn(client, 'transition').mockResolvedValue({ status: 'closed', statusCategory: 'done' })
    const comment = vi.spyOn(client, 'comment').mockResolvedValue({ id: 'note', url: null })
    const credential = { kind: 'token', payload: { token: 'test-token' } }
    const controller = new AbortController()
    const options = { checkpoint: { createdAt: 0, ids: [] }, continuation: null }
    await source.comments?.({}, credential, 'g/r#1', controller.signal, options)
    await source.transitions?.({}, credential, 'g/r#1', controller.signal)
    await source.transition?.({}, credential, 'g/r#1', 'closed', controller.signal)
    await source.comment?.({}, credential, 'g/r#1', { markdown: 'hello', writeId: 'unused', mentions: [{ id: 'bob', name: 'Bob' }] }, controller.signal)
    expect(comments).toHaveBeenCalledWith('g/r#1', controller.signal, options)
    expect(transitions).toHaveBeenCalledWith('g/r#1', controller.signal)
    expect(transition).toHaveBeenCalledWith('g/r#1', 'closed', controller.signal)
    expect(comment).toHaveBeenCalledWith('g/r#1', 'hello', [{ id: 'bob', name: 'Bob' }], controller.signal)
  })
})
