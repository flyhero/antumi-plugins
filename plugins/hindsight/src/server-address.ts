import { PluginError, pickText } from '@antumi/plugin-sdk'

// Loopback, or an IPv4 literal of a private or link-local network: a self-hosted server often has
// only plain http there, and its traffic does not cross the internet.
function intranet(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return false
  const [a = -1, b = -1] = parts.map(Number)
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
}

// The address without a trailing slash, a deployment path included. Plain http is refused away from
// the intranet unless the user opted in: the key and the memories ride in every request.
export function serverAddress(input: string, allowHttp: boolean, locale: string): string {
  let url: URL | undefined
  try { url = new URL(input.trim()) } catch {}
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new PluginError(pickText({
      'zh-CN': '服务器地址要填完整，带上协议和端口，不要包含账号密码或参数',
      en: 'Enter the full server address with its scheme and port, without credentials or parameters'
    }, locale))
  }
  if (url.protocol === 'http:' && !allowHttp && !intranet(url.hostname)) {
    throw new PluginError(pickText({
      'zh-CN': '自建的 Hindsight 需要用 https；本机和内网 IP 地址（如 192.168.1.10）可以用 http，其他 http 地址要在「连接安全」里选「允许任意 http 地址」',
      en: 'A self-hosted Hindsight needs https. Plain http works on this computer and on an intranet IP address such as 192.168.1.10; for any other http address, choose "Allow any http address" under Connection security'
    }, locale))
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}
