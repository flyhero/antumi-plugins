import { SourceError, type LoginSession, type SourceCredential } from '@antumi/plugin-sdk'
import { z } from 'zod'
import { readJson, reasonText } from './zentao-client.js'

// A token, or an account and password with the token they last gave. ZenTao up to 22.7 answers with
// the id of a web session, gone within a day; from 23.0 with a token that stays, a new one each
// time, so signing in is for when the token has stopped working and never for every call.
const ATTEMPTS = 3
const OUTDATED = '禅道没有接受保存的密码（可能改过密码，或账号被锁定），请重新登录'

export type SignIn = (base: string, account: string, password: string, signal: AbortSignal) => Promise<string>

// ZenTao turned the account and password down, for whatever reason it gives.
export class SignInRefused extends SourceError {}

export async function signIn(base: string, account: string, password: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<string> {
  let response: Response
  try {
    response = await fetchImpl(`${base}/tokens`, {
      method: 'POST', body: JSON.stringify({ account, password }), headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      // The password goes to the address the user gave and nowhere else.
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
    })
  } catch {
    if (signal.aborted) throw new SourceError('request-failed', '插件调用已取消')
    throw new SourceError('request-failed', '无法连接禅道，请检查 API 地址和网络')
  }
  // 403 is more likely a gateway in front of the site than ZenTao judging the password.
  if (response.status === 400 || response.status === 401) {
    const reason = await readJson(response, 64 * 1024).then(reasonText, () => '')
    throw new SignInRefused('auth-failed', `禅道没有接受这个账号和密码${reason}`)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new SourceError('request-failed', `禅道登录失败（HTTP ${response.status}）`)
  }
  const reply = z.object({ token: z.string().min(1) }).safeParse(await readJson(response, 64 * 1024))
  if (!reply.success) throw new SourceError('request-failed', '禅道没有返回 Token，请确认 RESTful API v1 地址')
  return reply.data.token
}

export function tokenOf({ kind, payload }: SourceCredential): string {
  if (payload.token) return payload.token
  throw kind === 'password' ? new SourceError('auth-failed', OUTDATED) : new SourceError('not-configured', '请先登录禅道')
}

// A password turned down is dropped with the token: ZenTao locks an account after a few wrong ones,
// and every sync would count.
export async function renewed(base: string, { kind, payload }: SourceCredential, signal: AbortSignal, enter: SignIn): Promise<SourceCredential | null> {
  const { account, password } = payload
  if (kind !== 'password' || !account || !password) return null
  try {
    return { kind, payload: { account, password, token: await enter(base, account, password, signal) } }
  } catch (error) {
    if (error instanceof SignInRefused) return { kind, payload: { account } }
    throw error
  }
}

// Asks for one or the other until ZenTao takes it. verify reads whose the token is.
export async function askToSignIn(session: LoginSession, base: string, signal: AbortSignal, enter: SignIn, verify: (token: string) => Promise<string>): Promise<{ credential: SourceCredential; account: string }> {
  const way = await session.prompt({
    kind: 'select', label: '登录方式', defaultValue: 'password', translations: { en: { label: 'Sign in with' } },
    options: [
      { value: 'password', label: '账号密码（过期后自动续期）', translations: { en: { label: 'Account and password (renews itself)' } } },
      { value: 'token', label: 'API Token', translations: { en: { label: 'API token' } } }
    ]
  })
  let error: string | undefined
  for (let attempt = 1; ; attempt++) {
    try {
      if (way === 'token') {
        const token = (await session.prompt({ kind: 'secret', label: '禅道 REST API Token', hint: '填写该禅道站点的 RESTful API v1 Token；过期后需要重新登录。', error, translations: { en: { label: 'ZenTao REST API token', hint: 'RESTful API v1 token for this site. Sign in again when it expires.' } } })).trim()
        if (!token) throw new SourceError('auth-failed', 'Token 不能为空')
        return { credential: { kind: 'token', payload: { token } }, account: await verify(token).catch((failure: unknown) => { throw failure instanceof SourceError && failure.code === 'auth-failed' ? new SourceError('auth-failed', 'Token 无效或已过期，请重新输入') : failure }) }
      }
      const account = (await session.prompt({ kind: 'text', label: '禅道账号', error, translations: { en: { label: 'ZenTao account' } } })).trim()
      const password = await session.prompt({ kind: 'secret', label: '密码', hint: '密码以明文保存在本机，仅当前系统用户可读，只用来向这个禅道站点登录，不会交给 Agent。', translations: { en: { label: 'Password', hint: 'Kept on this computer in plain text, readable only by your system user, and used only to sign in to this site. Never shared with Agents.' } } })
      if (!account || !password) throw new SourceError('auth-failed', '账号和密码不能为空')
      const token = await enter(base, account, password, signal)
      return { credential: { kind: 'password', payload: { account, password, token } }, account: await verify(token) }
    } catch (failure) {
      if (!(failure instanceof SourceError) || failure.code !== 'auth-failed' || attempt === ATTEMPTS) throw failure
      error = failure.message
    }
  }
}
