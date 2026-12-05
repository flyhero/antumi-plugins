import { MAX_ATTACHMENT_BYTES, SourceError } from '@antumi/plugin-sdk'
import { rasterType } from './zentao-images.js'

const REDIRECTS = new Set([301, 302, 303, 307, 308])
const MAX_HOPS = 3
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/octet-stream', 'binary/octet-stream']

// The token goes only to the ZenTao site. A redirect elsewhere gets no token, and must be https
// unless the site itself is plain http. A redirect to the login page answers with HTML, refused below.
function nextHop(location: string, from: URL, site: URL): URL {
  const url = new URL(location, from)
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && site.protocol === 'http:'))) {
    throw new SourceError('forbidden', '禅道图片跳转到了不支持的地址')
  }
  return url
}

// ZenTao 18 appends a PHP error page after the file it sends (allowed for in the size check); a
// PNG is cut after its IEND chunk.
const TRAILER_SLACK = 64 * 1024

function trimmed(bytes: Buffer): Buffer {
  if (rasterType(bytes) !== 'png') return bytes
  for (let at = 8; at + 12 <= bytes.length;) {
    const next = at + 12 + bytes.readUInt32BE(at)
    if (bytes.toString('latin1', at + 4, at + 8) === 'IEND') return next <= bytes.length ? bytes.subarray(0, next) : bytes
    at = next
  }
  return bytes
}

// One image file of the site, read with the REST token, within the attachment size limit.
export async function downloadZentaoImage(start: string, apiBase: string, token: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  const abort = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const site = new URL(apiBase)
  let url = new URL(start)
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    abort.throwIfAborted()
    let response: Response
    try {
      response = await fetchImpl(url.href, {
        headers: { Accept: 'image/png,image/jpeg,image/gif,image/webp,application/octet-stream', ...(url.origin === site.origin ? { Token: token } : {}) },
        redirect: 'manual', signal: abort
      })
    } catch {
      signal.throwIfAborted()
      throw new SourceError('request-failed', '无法下载禅道图片')
    }
    if (REDIRECTS.has(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location || hop === MAX_HOPS) throw new SourceError('request-failed', '禅道图片跳转次数过多')
      url = nextHop(location, url, site)
      continue
    }
    if (!response.ok) {
      await response.body?.cancel()
      const code = response.status === 404 ? 'not-found' : response.status === 401 ? 'auth-failed' : response.status === 403 ? 'forbidden' : 'request-failed'
      throw new SourceError(code, `禅道图片下载失败（HTTP ${response.status}）`)
    }
    // A file the account may not see comes back as a JSON or HTML page, not as the file.
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (mime && !TYPES.includes(mime)) {
      await response.body?.cancel()
      throw new SourceError('request-failed', '禅道没有返回图片，可能是账号无权查看')
    }
    if (Number(response.headers.get('content-length')) > MAX_ATTACHMENT_BYTES + TRAILER_SLACK) {
      await response.body?.cancel()
      throw new SourceError('response-too-large', '禅道图片超过大小限制')
    }
    const reader = response.body?.getReader()
    if (!reader) throw new SourceError('request-failed', '禅道图片为空')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        abort.throwIfAborted()
        if (done) break
        size += value.byteLength
        if (size > MAX_ATTACHMENT_BYTES + TRAILER_SLACK) throw new SourceError('response-too-large', '禅道图片超过大小限制')
        chunks.push(value)
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
    const bytes = trimmed(Buffer.concat(chunks))
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new SourceError('response-too-large', '禅道图片超过大小限制')
    if (!rasterType(bytes)) throw new SourceError('request-failed', '禅道返回的文件不是支持的图片')
    return bytes
  }
  throw new SourceError('request-failed', '无法下载禅道图片')
}
