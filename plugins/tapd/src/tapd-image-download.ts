import { MAX_ATTACHMENT_BYTES, SourceError } from '@antumi/plugin-sdk'

const REDIRECTS = new Set([301, 302, 303, 307, 308])
const MAX_HOPS = 3

// get_image's link is signed in its query, so it gets no token, and every hop must be https.
function hop(location: string, from?: URL): URL {
  let url: URL
  try { url = new URL(location, from) } catch { throw new SourceError('request-failed', 'TAPD 返回的图片地址无效') }
  if (url.protocol !== 'https:' || url.username || url.password) throw new SourceError('forbidden', 'TAPD 返回的图片地址不安全')
  return url
}

// The formats Antumi keeps; TAPD also takes BMP, which is left out.
export function rasterImage(bytes: Uint8Array): boolean {
  const prefix = Buffer.from(bytes.subarray(0, 12))
  return prefix.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    || /^(GIF87a|GIF89a)/.test(prefix.toString('ascii'))
    || (prefix.toString('ascii', 0, 4) === 'RIFF' && prefix.toString('ascii', 8, 12) === 'WEBP')
}

export async function downloadImage(link: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  let url = hop(link)
  for (let hops = 0; ; hops++) {
    signal.throwIfAborted()
    let response: Response
    try {
      response = await fetchImpl(url.href, { headers: { Accept: 'image/*' }, redirect: 'manual', signal })
    } catch {
      signal.throwIfAborted()
      throw new SourceError('request-failed', '无法下载 TAPD 图片')
    }
    if (REDIRECTS.has(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location || hops === MAX_HOPS) throw new SourceError('request-failed', 'TAPD 图片重定向次数过多')
      url = hop(location, url)
      continue
    }
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
    if (!response.ok || mime.startsWith('text/') || mime === 'application/json') {
      await response.body?.cancel()
      throw new SourceError('request-failed', `TAPD 图片下载失败（HTTP ${response.status}）`)
    }
    if (Number(response.headers.get('content-length')) > MAX_ATTACHMENT_BYTES) {
      await response.body?.cancel()
      throw new SourceError('response-too-large', 'TAPD 图片超过大小上限')
    }
    const reader = response.body?.getReader()
    if (!reader) throw new SourceError('request-failed', 'TAPD 图片是空的')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        signal.throwIfAborted()
        if (done) break
        size += value.byteLength
        if (size > MAX_ATTACHMENT_BYTES) throw new SourceError('response-too-large', 'TAPD 图片超过大小上限')
        chunks.push(value)
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
    const bytes = Buffer.concat(chunks)
    if (!rasterImage(bytes)) throw new SourceError('request-failed', 'TAPD 图片不是支持的格式')
    return bytes
  }
}
