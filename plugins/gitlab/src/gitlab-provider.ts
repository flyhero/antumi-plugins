import { GitLabClient, parseKey, type GitLabApi, type GitLabCredentials } from './gitlab-client.js'
import { gitlabIssueSnapshot } from './gitlab-snapshot.js'
import { formatQuery, normalizeBaseUrl, normalizeProjectPath, parseQuery } from './gitlab-settings.js'
import { SourceError } from './source-error.js'
import { MAX_TASK_IMAGES, MAX_SOURCE_IMAGE_BYTES, type SourceCredential, type SourceFetchOptions, type SourcePlugin, type SourceSettings } from '@antumi/plugin-sdk'

const LOGIN_ATTEMPTS = 3

function gitlabCredentials(credential: SourceCredential): GitLabCredentials {
  const { token } = credential.payload
  if (credential.kind !== 'token' || !token) {
    throw new SourceError('not-configured', 'the saved GitLab credential is incomplete; sign in again')
  }
  return { token }
}

export function gitlabProvider(connect: (base: string, credentials: GitLabCredentials) => GitLabApi = (base, c) => new GitLabClient(base, c)) {
  const clients = new Map<string, GitLabApi>()
  const client = (settings: SourceSettings, credential: SourceCredential): GitLabApi => {
    // Normalised again here: a credential must only ever reach the address it was saved for.
    const base = normalizeBaseUrl(settings.baseUrl)
    const credentials = gitlabCredentials(credential)
    const id = `${base}\n${credentials.token}`
    const cached = clients.get(id)
    if (cached) return cached
    if (clients.size >= 8) clients.clear()
    const created = connect(base, credentials)
    clients.set(id, created)
    return created
  }

  return {
    id: 'gitlab',
    normalizeSettings: (values) => {
      const baseUrl = normalizeBaseUrl(values.baseUrl)
      return { baseUrl, query: formatQuery(parseQuery(values.query)), project: normalizeProjectPath(values.project, baseUrl) }
    },
    normalizeKey: (key) => key.trim(),
    envCredential: (env) => {
      const token = env.ANTUMI_GITLAB_TOKEN
      return token ? { kind: 'token', payload: { token } } : null
    },

    async login(session, settings, signal) {
      const base = normalizeBaseUrl(settings.baseUrl)
      let error: string | undefined
      for (let attempt = 1; ; attempt += 1) {
        const token = (
          await session.prompt({
            translations: { en: {
              hint: `Personal access token for ${base}. The read_api scope is enough to sync; closing issues and posting comments needs the api scope. Project and group access tokens work too. Your token stays on this computer and is never shared with Agents.`,
              ...(error ? { error: 'Access token is invalid. Try again' } : {})
            } },
            kind: 'secret',
            label: 'Access token',
            hint: `${base} 的 Personal access token。只同步选 read_api 即可；回写（关闭 Issue、发评论）要选 api。也可以用项目或群组的访问令牌。token 只保存在本机，不会交给 Agent。`,
            link: { url: `${base}/-/profile/personal_access_tokens?name=Antumi&scopes=api`, label: '在 GitLab 设置里创建', translations: { en: { label: 'Create in GitLab settings' } } },
            error
          })
        ).trim()
        try {
          const { username } = await connect(base, { token }).myself(signal)
          return { credential: { kind: 'token', payload: { token } }, account: username }
        } catch (failure) {
          if (!(failure instanceof SourceError) || failure.code !== 'auth-failed' || attempt >= LOGIN_ATTEMPTS) throw failure
          error = 'Access token 不对或已过期，请重新输入'
        }
      }
    },

    comments: (settings, credential, key, signal, options) => {
      const api = client(settings, credential)
      if (!api.commentChanges) throw new SourceError('request-failed', 'Comment sync is unavailable')
      return api.commentChanges(key, signal, options)
    },
    image: (settings, credential, key, id, signal) => {
      const api = client(settings, credential)
      if (!api.commentImage) throw new SourceError('request-failed', 'Comment images are unavailable')
      return api.commentImage(key, id, signal)
    },
    transitions: (settings, credential, key, signal) => {
      const api = client(settings, credential)
      if (!api.transitions) throw new SourceError('request-failed', 'Writeback is unavailable')
      return api.transitions(key, signal)
    },
    transition: (settings, credential, key, id, signal) => {
      const api = client(settings, credential)
      if (!api.transition) throw new SourceError('request-failed', 'Writeback is unavailable')
      return api.transition(key, id, signal)
    },
    // GitLab has no idempotency key for notes, so writeId is not passed on.
    comment: (settings, credential, key, { markdown, mentions }, signal) => {
      const api = client(settings, credential)
      if (!api.comment) throw new SourceError('request-failed', 'Writeback is unavailable')
      return api.comment(key, markdown, mentions ?? [], signal)
    },
    list: async (settings, credential, signal) => {
      const base = normalizeBaseUrl(settings.baseUrl)
      return client(settings, credential).list(parseQuery(settings.query), normalizeProjectPath(settings.project, base), signal)
    },

    async fetch(settings, credential, key, signal, options?: SourceFetchOptions) {
      parseKey(key)
      const api = client(settings, credential)
      const issue = await api.issue(key, signal)
      signal.throwIfAborted()
      const candidates = issue.images ?? []
      const wanted = candidates.slice(0, MAX_TASK_IMAGES)
      if (options?.images === false) return {
        ...issue, markdown: gitlabIssueSnapshot(issue, wanted.length ? `（${wanted.length} 张图片稍后下载）` : ''), images: [], imagesDeferred: wanted.length
      }
      const images: { name: string; bytes: Uint8Array }[] = []
      const downloading = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      let size = 0
      for (let at = 0; at < wanted.length && size < MAX_SOURCE_IMAGE_BYTES && !downloading.aborted; at += 3) {
        signal.throwIfAborted()
        const fetched = await Promise.all(wanted.slice(at, at + 3).map(async (image) => {
          try {
            const bytes = await api.download?.(image, downloading)
            return bytes ? { name: image.name, bytes } : null
          } catch {
            signal.throwIfAborted()
            return null
          }
        }))
        for (const image of fetched) {
          if (image && size + image.bytes.byteLength <= MAX_SOURCE_IMAGE_BYTES) { images.push(image); size += image.bytes.byteLength }
        }
      }
      signal.throwIfAborted()
      const lost = candidates.length - images.length
      const note = candidates.length ? `（已下载 ${images.length} 张图片${lost ? `；另有 ${lost} 张图片未能下载或超出数量、大小限制，原链接保留在正文中` : ''}）` : ''
      return { ...issue, markdown: gitlabIssueSnapshot(issue, note), images }
    }
  } satisfies SourcePlugin
}
