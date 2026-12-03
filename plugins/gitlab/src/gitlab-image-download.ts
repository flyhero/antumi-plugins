import { MAX_ATTACHMENT_BYTES } from '@antumi/plugin-sdk'
import type { GitLabImage } from './gitlab-images.js'
import { SourceError } from './source-error.js'

const REDIRECTS = new Set([301, 302, 303, 307, 308])
const MAX_HOPS = 3

// Where an upload can be read: the uploads API (GitLab 17.4+), then the web route older versions serve.
function candidates(base: string, image: GitLabImage): string[] {
  const secret = encodeURIComponent(image.secret)
  const filename = encodeURIComponent(image.filename)
  const api = `${base}/api/v4/projects/${encodeURIComponent(image.project)}/uploads/${secret}/${filename}`
  const web = /^[0-9]+$/.test(image.project) ? `${base}/-/project/${image.project}/uploads/${secret}/${filename}` : `${base}/${image.project}/uploads/${secret}/${filename}`
  return [api, web]
}

// The token goes only to the instance. Object storage may take over through a redirect; it gets
// no token, and must be https unless the instance itself is plain http.
function nextHop(location: string, from: URL, base: URL): URL {
  const url = new URL(location, from)
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && base.protocol === 'http:'))) {
    throw new SourceError('forbidden', 'Unsupported image address')
  }
  return url
}

function rasterImage(bytes: Uint8Array): boolean {
  const prefix = Buffer.from(bytes.subarray(0, 12))
  return prefix.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    || /^(GIF87a|GIF89a)/.test(prefix.toString('ascii'))
    || (prefix.toString('ascii', 0, 4) === 'RIFF' && prefix.toString('ascii', 8, 12) === 'WEBP')
}

class Missing extends Error {}

async function download(start: string, base: URL, token: string, abort: AbortSignal, fetchImpl: typeof fetch): Promise<Uint8Array> {
  let url = new URL(start)
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    abort.throwIfAborted()
    let response: Response
    try {
      response = await fetchImpl(url.href, {
        headers: { Accept: 'image/png,image/jpeg,image/gif,image/webp,application/octet-stream', 'User-Agent': 'Antumi', ...(url.origin === base.origin ? { Authorization: `Bearer ${token}` } : {}) },
        redirect: 'manual', signal: abort
      })
    } catch {
      abort.throwIfAborted()
      throw new SourceError('request-failed', 'Could not download a GitLab image')
    }
    if (REDIRECTS.has(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location || hop === MAX_HOPS) throw new SourceError('request-failed', 'GitLab image redirected too many times')
      url = nextHop(location, url, base)
      continue
    }
    if (response.status === 404 && url.origin === base.origin) {
      await response.body?.cancel()
      throw new Missing()
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new SourceError('request-failed', `GitLab image download failed (${response.status})`)
    }
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (mime && !['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/octet-stream', 'binary/octet-stream'].includes(mime)) {
      await response.body?.cancel()
      throw new SourceError('request-failed', 'GitLab upload is not a supported image')
    }
    if (Number(response.headers.get('content-length')) > MAX_ATTACHMENT_BYTES) {
      await response.body?.cancel()
      throw new SourceError('response-too-large', 'GitLab image exceeds the attachment size limit')
    }
    const reader = response.body?.getReader()
    if (!reader) throw new SourceError('request-failed', 'GitLab image was empty')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value: chunk } = await reader.read()
        abort.throwIfAborted()
        if (done) break
        size += chunk.byteLength
        if (size > MAX_ATTACHMENT_BYTES) throw new SourceError('response-too-large', 'GitLab image exceeds the attachment size limit')
        chunks.push(chunk)
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
    const bytes = Buffer.concat(chunks)
    if (!rasterImage(bytes)) throw new SourceError('request-failed', 'GitLab upload is not a supported image')
    return bytes
  }
  throw new SourceError('request-failed', 'Could not download a GitLab image')
}

export async function downloadGitLabImage(base: string, image: GitLabImage, token: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  const abort = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const root = new URL(base)
  for (const url of candidates(base, image)) {
    try {
      return await download(url, root, token, abort, fetchImpl)
    } catch (error) {
      if (!(error instanceof Missing)) throw error
    }
  }
  throw new SourceError('not-found', 'The GitLab upload was not found')
}
