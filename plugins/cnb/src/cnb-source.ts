import { SourceError, type SourceCredential, type SourcePlugin } from '@antumi/plugin-sdk'
import { CnbClient } from './cnb-client.js'
import { normalizeSettings, parseKey, siteSettings } from './cnb-settings.js'

function token(credential: SourceCredential): string {
  const value = credential.kind === 'token' ? credential.payload.token?.trim() : ''
  if (!value || /\s/.test(value)) throw new SourceError('not-configured', '请先登录腾讯 CNB')
  return value
}

export function cnbSource(connect = (key: string, settings: Record<string, string>) => new CnbClient(key, globalThis.fetch, settings)): SourcePlugin {
  const client = (values: Readonly<Record<string, string>>, credential: SourceCredential) => {
    const settings = normalizeSettings(values)
    const value = token(credential)
    const site = siteSettings(settings)
    // A credential saved without its site counts as the public cloud's.
    const saved = siteSettings({ baseUrl: credential.payload.baseUrl ?? 'https://cnb.cool', apiBaseUrl: credential.payload.apiBaseUrl ?? 'https://api.cnb.cool' })
    if (site.baseUrl !== saved.baseUrl || site.apiBaseUrl !== saved.apiBaseUrl) throw new SourceError('not-configured', 'CNB 站点已变更，请在新站点重新登录')
    return connect(value, settings)
  }
  return {
    id: 'cnb',
    normalizeSettings,
    normalizeKey(value) {
      const key = parseKey(value)
      return `${key.repository}#${key.number}`
    },
    envCredential(env) {
      const value = env.ANTUMI_CNB_TOKEN?.trim()
      return value ? { kind: 'token', payload: { token: value, ...siteSettings({ baseUrl: env.ANTUMI_CNB_BASE_URL ?? '', apiBaseUrl: env.ANTUMI_CNB_API_BASE_URL ?? '' }) } } : null
    },
    async login(session, values, signal) {
      const settings = normalizeSettings(values)
      const site = siteSettings(settings)
      let error: string | undefined
      for (let attempt = 0; attempt < 3; attempt++) {
        signal.throwIfAborted()
        const value = (await session.prompt({
          kind: 'secret', label: 'CNB 访问令牌', error,
          hint: `${site.baseUrl} 的令牌。同步需要 account-profile:r、repo-issue:r 和 repo-notes:r；改状态需要 repo-issue:rw，发评论需要 repo-notes:rw。私有仓库还需授权资源。`,
          translations: { en: { label: 'CNB access token', hint: `Token for ${site.baseUrl}. Sync needs account-profile:r, repo-issue:r and repo-notes:r. Status changes need repo-issue:rw; comments need repo-notes:rw. Private repositories require resource access.` } },
          link: { url: `${site.baseUrl}/profile/token`, label: '创建访问令牌' }
        })).trim()
        if (!value || /\s/.test(value)) { error = '请输入不含空白字符的访问令牌'; continue }
        try {
          const user = await connect(value, settings).myself(signal)
          return { credential: { kind: 'token', payload: { token: value, ...site } }, account: user.username }
        } catch (failure) {
          if (!(failure instanceof SourceError) || failure.code !== 'auth-failed' || attempt === 2) throw failure
          error = '访问令牌无效或已过期，请重新输入'
        }
      }
      throw new SourceError('auth-failed', 'CNB 登录失败')
    },
    list(settings, credential, signal) {
      return client(settings, credential).list(normalizeSettings(settings), signal)
    },
    fetch(settings, credential, key, signal) {
      return client(settings, credential).detail(key, signal)
    },
    comments(settings, credential, key, signal, options) {
      return client(settings, credential).comments(key, signal, options)
    },
    transitions(settings, credential, key, signal) {
      return client(settings, credential).transitions(key, signal)
    },
    transition(settings, credential, key, id, signal) {
      return client(settings, credential).transition(key, id, signal)
    },
    comment(settings, credential, key, { markdown, mentions }, signal) {
      return client(settings, credential).comment(key, markdown, mentions ?? [], signal)
    }
  }
}
