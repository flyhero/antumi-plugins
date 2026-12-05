import { SourceError, type SourceCredential, type SourceFetchOptions, type SourcePlugin } from '@antumi/plugin-sdk'
import { TapdClient } from './tapd-client.js'
import { imageName, tapdImagePath } from './tapd-images.js'
import { itemKey, itemKind, itemRef, parseKey, parseWorkspaces, workspaceCandidates } from './tapd-url.js'

function token(credential: SourceCredential): string {
  if (credential.kind !== 'token' || !credential.payload.token) throw new SourceError('not-configured', '请先登录 TAPD')
  return credential.payload.token
}

// The project an item is read from after it was imported: the one its long ID names, else the first
// configured. Comment sync and writing back both go there.
function projectOf(settings: Readonly<Record<string, string>>, id: string): string {
  const [workspace = ''] = workspaceCandidates(id, parseWorkspaces(settings.workspace ?? ''))
  return workspace
}

export function tapdSource(connect = (key: string) => new TapdClient(key)): SourcePlugin {
  return {
    id: 'tapd',
    normalizeSettings(values) {
      const workspace = parseWorkspaces(values.workspace ?? '').join(',')
      const kind = itemKind(values.kind || 'story')
      if (!kind) throw new SourceError('invalid-settings', '不支持的 TAPD 事项类型')
      const assignee = values.assignee === undefined ? '@me' : values.assignee.trim()
      if (assignee.length > 100 || /[;,]/.test(assignee)) throw new SourceError('invalid-settings', '处理人只能填一个 TAPD 昵称')
      const state = values.state || 'active'
      if (state !== 'active' && state !== 'all') throw new SourceError('invalid-settings', '不支持的状态范围')
      return { workspace, kind, assignee, state }
    },
    normalizeKey: (value) => itemKey(itemRef(value)),
    envCredential: (env) => env.ANTUMI_TAPD_TOKEN ? { kind: 'token', payload: { token: env.ANTUMI_TAPD_TOKEN } } : null,
    async login(session, _settings, signal) {
      let error: string | undefined
      for (let attempt = 0; attempt < 3; attempt++) {
        const key = (await session.prompt({
          kind: 'secret', label: 'TAPD 个人访问令牌', hint: '在 TAPD 的「我的设置 → 个人访问令牌」创建，令牌只显示一次。', error,
          translations: { en: { label: 'TAPD personal access token', hint: 'Create one in TAPD under My Settings → Personal Access Token. It is shown only once.' } }
        })).trim()
        if (!key) { error = '令牌不能为空'; continue }
        try {
          const user = await connect(key).user(signal)
          return { credential: { kind: 'token', payload: { token: key } }, account: user.name && user.name !== user.nick ? `${user.name} (${user.nick})` : user.nick }
        } catch (failure) {
          if (!(failure instanceof SourceError) || failure.code !== 'auth-failed' || attempt === 2) throw failure
          error = '令牌无效或已失效，请重新输入'
        }
      }
      throw new SourceError('auth-failed', 'TAPD 登录失败')
    },
    list: (settings, credential, signal) => connect(token(credential)).list(settings, signal),
    fetch(settings, credential, key, signal, options?: SourceFetchOptions) {
      const { kind, id } = parseKey(key)
      const workspaces = parseWorkspaces(settings.workspace ?? '')
      return connect(token(credential)).issue(workspaceCandidates(id, workspaces), kind, id, signal, workspaces.length > 1, options?.images !== false)
    },
    comments(settings, credential, key, signal, options) {
      const { kind, id } = parseKey(key)
      return connect(token(credential)).commentChanges(projectOf(settings, id), kind, id, signal, options)
    },
    // A comment's image, by the path comments() listed; TAPD gives it only from the item's project.
    async image(settings, credential, key, imageId, signal) {
      const { id } = parseKey(key)
      const path = tapdImagePath(imageId)
      if (path === null || path !== imageId) throw new SourceError('not-found', '无效的 TAPD 图片')
      return { name: imageName(path), bytes: await connect(token(credential)).image(projectOf(settings, id), path, signal) }
    },
    transitions(settings, credential, key, signal) {
      const { kind, id } = parseKey(key)
      return connect(token(credential)).transitions(projectOf(settings, id), kind, id, signal)
    },
    transition(settings, credential, key, target, signal) {
      const { kind, id } = parseKey(key)
      return connect(token(credential)).transition(projectOf(settings, id), kind, id, target, signal)
    },
    comment(settings, credential, key, { markdown }, signal) {
      const { kind, id } = parseKey(key)
      return connect(token(credential)).comment(projectOf(settings, id), kind, id, markdown, signal)
    }
  }
}
