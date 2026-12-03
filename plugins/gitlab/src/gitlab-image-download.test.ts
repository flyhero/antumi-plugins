import { describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENT_BYTES } from '@antumi/plugin-sdk'
import { downloadGitLabImage } from './gitlab-image-download.js'

const base = 'https://example.com/gitlab'
const image = { id: 'x', name: 'shot', project: 'group/sub/project', secret: 'e347c11f3d02db441cb670dd122b111d', filename: 'a b.png' }
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])
const signal = new AbortController().signal
type Call = { url: string; authorization: string | null; redirect: string | undefined }

function recorder(reply: (url: string, index: number) => Response) {
  const calls: Call[] = []
  const fetcher: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization'), redirect: init?.redirect })
    return reply(String(url), calls.length - 1)
  }
  return { fetcher, calls }
}

describe('GitLab image download', () => {
  it('reads an upload through the uploads API on the instance, with the token', async () => {
    const { fetcher, calls } = recorder(() => new Response(png, { headers: { 'content-type': 'application/octet-stream' } }))
    expect(await downloadGitLabImage(base, image, 'secret', signal, fetcher)).toEqual(Buffer.from(png))
    expect(calls).toEqual([{
      url: 'https://example.com/gitlab/api/v4/projects/group%2Fsub%2Fproject/uploads/e347c11f3d02db441cb670dd122b111d/a%20b.png',
      authorization: 'Bearer secret', redirect: 'manual'
    }])
  })

  it('falls back to the web route on versions without the uploads API, and by id for /-/project/ links', async () => {
    const { fetcher, calls } = recorder((_url, index) => index === 0 ? Response.json({ message: '404 Not Found' }, { status: 404 }) : new Response(png))
    await downloadGitLabImage(base, image, 'secret', signal, fetcher)
    expect(calls.map((call) => call.url)).toEqual([
      'https://example.com/gitlab/api/v4/projects/group%2Fsub%2Fproject/uploads/e347c11f3d02db441cb670dd122b111d/a%20b.png',
      'https://example.com/gitlab/group/sub/project/uploads/e347c11f3d02db441cb670dd122b111d/a%20b.png'
    ])
    const byId = recorder((_url, index) => index === 0 ? new Response(null, { status: 404 }) : new Response(png))
    await downloadGitLabImage(base, { ...image, project: '42' }, 'secret', signal, byId.fetcher)
    expect(byId.calls.map((call) => call.url)).toEqual([
      'https://example.com/gitlab/api/v4/projects/42/uploads/e347c11f3d02db441cb670dd122b111d/a%20b.png',
      'https://example.com/gitlab/-/project/42/uploads/e347c11f3d02db441cb670dd122b111d/a%20b.png'
    ])
    const gone = recorder(() => new Response(null, { status: 404 }))
    await expect(downloadGitLabImage(base, image, 'secret', signal, gone.fetcher)).rejects.toMatchObject({ code: 'not-found' })
  })

  it('follows object storage redirects without the token', async () => {
    const { fetcher, calls } = recorder((_url, index) => index === 0
      ? new Response(null, { status: 302, headers: { location: 'https://bucket.s3.example/uploads/a.png?X-Amz-Signature=s' } })
      : new Response(png, { headers: { 'content-type': 'image/png' } }))
    await downloadGitLabImage(base, image, 'secret', signal, fetcher)
    expect(calls.map((call) => call.authorization)).toEqual(['Bearer secret', null])
    expect(calls.every((call) => call.redirect === 'manual')).toBe(true)
  })

  it('refuses a plain-http or credentialed redirect from an https instance, and bounds loops', async () => {
    for (const location of ['http://bucket.intra/a.png', 'https://u:p@bucket.example/a.png', 'file:///etc/passwd']) {
      const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 302, headers: { location } }))
      await expect(downloadGitLabImage(base, image, 'secret', signal, fetcher)).rejects.toMatchObject({ code: 'forbidden' })
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
    const loop = vi.fn<typeof fetch>(async () => new Response(null, { status: 302, headers: { location: `${base}/x` } }))
    await expect(downloadGitLabImage(base, image, 'secret', signal, loop)).rejects.toMatchObject({ code: 'request-failed' })
    expect(loop).toHaveBeenCalledTimes(4)
  })

  it('lets an http instance redirect to its http object storage', async () => {
    const { fetcher, calls } = recorder((_url, index) => index === 0 ? new Response(null, { status: 302, headers: { location: 'http://minio.intra:9000/a.png' } }) : new Response(png))
    await downloadGitLabImage('http://gitlab.intra', image, 'secret', signal, fetcher)
    expect(calls.map((call) => [call.url, call.authorization])).toEqual([
      ['http://gitlab.intra/api/v4/projects/group%2Fsub%2Fproject/uploads/e347c11f3d02db441cb670dd122b111d/a%20b.png', 'Bearer secret'],
      ['http://minio.intra:9000/a.png', null]
    ])
  })

  it('rejects oversized declarations and streams without buffering the full response', async () => {
    const cancel = vi.fn()
    const declared = new ReadableStream<Uint8Array>({ cancel })
    await expect(downloadGitLabImage(base, image, 'secret', signal, async () => new Response(declared, { headers: { 'content-length': String(MAX_ATTACHMENT_BYTES + 1) } }))).rejects.toMatchObject({ code: 'response-too-large' })
    expect(cancel).toHaveBeenCalled()
    const streamed = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) }, cancel })
    await expect(downloadGitLabImage(base, image, 'secret', signal, async () => new Response(streamed))).rejects.toMatchObject({ code: 'response-too-large' })
    expect(cancel).toHaveBeenCalledTimes(2)
  })

  it('rejects sign-in pages, SVG, non-image bytes and HTTP failures', async () => {
    for (const response of [new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } }), new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }), new Response('not an image', { headers: { 'content-type': 'image/png' } }), new Response(null, { status: 500 })]) {
      await expect(downloadGitLabImage(base, image, 'secret', signal, async () => response)).rejects.toMatchObject({ code: 'request-failed' })
    }
  })

  it('honors cancellation and keeps addresses out of network errors', async () => {
    const fetcher = vi.fn<typeof fetch>()
    await expect(downloadGitLabImage(base, image, 'secret', AbortSignal.abort(), fetcher)).rejects.toBeDefined()
    expect(fetcher).not.toHaveBeenCalled()
    await expect(downloadGitLabImage(base, image, 'secret', signal, async () => { throw new Error('failed https://example.com/gitlab/secret') })).rejects.toMatchObject({ message: 'Could not download a GitLab image' })
  })
})
