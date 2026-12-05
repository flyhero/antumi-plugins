import { describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENT_BYTES } from '@antumi/plugin-sdk'
import { TapdClient } from './tapd-client.js'
import { downloadImage } from './tapd-image-download.js'
import { findImages, tapdImagePath } from './tapd-images.js'
import { tapdSource } from './tapd-source.js'

const signal = new AbortController().signal
const token = 'tapd-secret-token'
const ws = '20003271'
const storyId = '1120003271001000012'
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
const JPEG = new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70])
const ok = (data: unknown) => Response.json({ status: 1, info: 'success', data })
const image = (bytes: Uint8Array, type = 'image/png') => new Response(bytes, { headers: { 'content-type': type } })
// As documented for GET /files/get_image: one image's short-lived link, wrapped in Attachment.
const link = (path: string, url: string) => ok({ Attachment: {
  type: 'tfl_image', value: path, workspace_id: Number(ws), filename: path.slice(path.lastIndexOf('/') + 1), download_url: url
} })
const signed = (name: string) => `https://file.tapd.cn/attachments/tmp_download/${name}?salt=73aa5cb4&time=1689686364`

type Call = { url: URL, init: RequestInit | undefined }
// The API and the signed download host, each answering by path.
function server(routes: Record<string, (url: URL) => Response>) {
  const calls: Call[] = []
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input))
    calls.push({ url, init })
    const route = routes[`${url.origin}${url.pathname}`]
    if (!route) throw new Error(`unexpected request ${url.href}`)
    return route(url)
  })
  const headers = (call: Call) => new Headers(call.init?.headers)
  return { calls, headers, fetcher, client: new TapdClient(token, fetcher, async () => {}) }
}

const api = {
  'https://api.tapd.cn/users/info': () => ok({ nick: 'ann', name: '安' }),
  'https://api.tapd.cn/workspaces/get_workspace_info': () => ok({ Workspace: { id: ws, name: '商城', category: 'project' } }),
  'https://api.tapd.cn/workflows/status_map': () => ok({ developing: '实现中' }),
  'https://api.tapd.cn/workflows/last_steps': () => ok({}),
  'https://api.tapd.cn/attachments': () => ok([])
}
const story = (description: string) => () => ok([{ Story: {
  id: storyId, name: 'Login', status: 'developing', owner: 'ann', creator: 'carl', created: '2026-11-01 09:00:00', modified: '2026-11-20 10:00:00', description
} }])
const comments = (...descriptions: string[]) => () => ok(descriptions.map((description, at) => ({ Comment: {
  id: String(501 + at), description, author: 'bob', created: `2026-11-20 1${at}:00:00`, modified: `2026-11-20 1${at}:00:00`
} })))

const description = [
  '<p>Steps <img src="/tfl/captures/2026-11/tapd_20003271_base64_1_1.png" alt="login"></p>',
  '<p><img src="https://evil.example/tfl/captures/x.png" alt="outside"> <img src="//evil.example/tfl/captures/y.png"></p>',
  '<p>Again <img src="https://www.tapd.cn/tfl/captures/2026-11/tapd_20003271_base64_1_1.png"></p>',
  '<p><img src="/tfl/captures/2026-11/broken.png"> see <a href="/20003271/prong/stories/view/1">story</a></p>'
].join('')

describe('TAPD images in rich text', () => {
  it('takes only images TAPD hosts, by the path get_image takes', () => {
    expect(tapdImagePath('/tfl/captures/2023-07/tapd_10104801_base64_1689686020_146.png')).toBe('/tfl/captures/2023-07/tapd_10104801_base64_1689686020_146.png')
    expect(tapdImagePath(' https://www.tapd.cn/tfl/captures/a.png?x=1 ')).toBe('/tfl/captures/a.png')
    expect(tapdImagePath('http://tapd.cn/tfl/captures/%E5%9B%BE.png')).toBe('/tfl/captures/图.png')
    for (const src of [
      '//evil.example/tfl/captures/a.png', 'https://evil.example/tfl/captures/a.png', 'https://www.tapd.cn.evil.example/tfl/a.png',
      'https://user:pw@www.tapd.cn/tfl/a.png', 'https://www.tapd.cn:8443/tfl/a.png', 'ftp://www.tapd.cn/tfl/a.png',
      '/img/logo.png', '/tfl/../img/logo.png', '/tfl/%2e%2e/x.png', 'data:image/png;base64,iVBORw0KGgo=', '', `/tfl/${'a'.repeat(500)}.png`
    ]) expect(tapdImagePath(src), src).toBeNull()
  })

  it('finds them in the order the text shows them, each once', () => {
    expect(findImages([description, '<p><img src="/tfl/captures/c.png"><img src="/tfl/captures/2026-11/broken.png"></p>']).map((found) => found.path)).toEqual([
      '/tfl/captures/2026-11/tapd_20003271_base64_1_1.png', '/tfl/captures/2026-11/broken.png', '/tfl/captures/c.png'
    ])
  })
})

describe('TAPD image download', () => {
  it('fetches each image through get_image, the signed link without the token, and notes the one that failed', async () => {
    const { calls, headers, client } = server({
      ...api,
      'https://api.tapd.cn/stories': story(description),
      'https://api.tapd.cn/comments': comments('<p>Shot <img src="/tfl/captures/2026-11/comment.jpg"></p>'),
      'https://api.tapd.cn/files/get_image': (url) => {
        const path = url.searchParams.get('image_path') ?? ''
        if (path.endsWith('broken.png')) return Response.json({ status: 0, info: 'image not found', data: null })
        return link(path, signed(path.endsWith('.jpg') ? 'b' : 'a'))
      },
      'https://file.tapd.cn/attachments/tmp_download/a': () => image(PNG),
      'https://file.tapd.cn/attachments/tmp_download/b': () => image(JPEG, 'application/octet-stream')
    })
    const issue = await client.issue([ws], 'story', storyId, signal)

    expect(issue.images?.map((found) => [found.name, [...found.bytes.subarray(0, 3)]])).toEqual([
      ['tapd_20003271_base64_1_1.png', [137, 80, 78]], ['comment.jpg', [255, 216, 255]]
    ])
    expect(issue.imagesDeferred).toBeUndefined()
    expect(issue.markdown).toContain('Steps （图片 1）')
    expect(issue.markdown).toContain('Again （图片 1）')
    expect(issue.markdown).toContain('（图片未能下载） see [story](https://www.tapd.cn/20003271/prong/stories/view/1)')
    expect(issue.markdown).toContain('Shot （图片 2）')
    expect(issue.markdown).toContain('[图片：outside](<https://evil.example/tfl/captures/x.png>)')
    expect(issue.markdown).not.toMatch(/!\[/)

    const asked = calls.filter((call) => call.url.pathname === '/files/get_image')
    expect(asked.map((call) => [call.url.searchParams.get('workspace_id'), call.url.searchParams.get('image_path')])).toEqual([
      [ws, '/tfl/captures/2026-11/tapd_20003271_base64_1_1.png'], [ws, '/tfl/captures/2026-11/broken.png'], [ws, '/tfl/captures/2026-11/comment.jpg']
    ])
    expect(asked.every((call) => headers(call).get('authorization') === `Bearer ${token}`)).toBe(true)
    const downloads = calls.filter((call) => call.url.hostname === 'file.tapd.cn')
    expect(downloads).toHaveLength(2)
    expect(downloads.every((call) => !headers(call).has('authorization') && call.init?.redirect === 'manual')).toBe(true)
    expect(calls.some((call) => call.url.hostname.includes('evil'))).toBe(false)
  })

  it('leaves the images for a later fetch when asked, counting them', async () => {
    const { calls, fetcher } = server({ ...api, 'https://api.tapd.cn/stories': story(description), 'https://api.tapd.cn/comments': comments() })
    const source = tapdSource(() => new TapdClient(token, fetcher, async () => {}))
    const issue = await source.fetch({ workspace: ws }, { kind: 'token', payload: { token } }, `story-${storyId}`, signal, { images: false })
    expect(issue).toMatchObject({ images: [], imagesDeferred: 2 })
    expect(issue.markdown).toContain('Steps （图片 1）')
    expect(issue.markdown).toContain('（图片 2） see')
    expect(calls.some((call) => call.url.pathname === '/files/get_image')).toBe(false)
  })

  it('fetches at most MAX_TASK_IMAGES and says the rest were left out', async () => {
    const many = Array.from({ length: 22 }, (_, at) => `<img src="/tfl/captures/${at}.png">`).join(' ')
    const { calls, client } = server({
      ...api, 'https://api.tapd.cn/stories': story(`<p>${many}</p>`), 'https://api.tapd.cn/comments': comments(),
      'https://api.tapd.cn/files/get_image': (url) => link(url.searchParams.get('image_path') ?? '', signed('a')),
      'https://file.tapd.cn/attachments/tmp_download/a': () => image(PNG)
    })
    const issue = await client.issue([ws], 'story', storyId, signal)
    expect(issue.images).toHaveLength(20)
    expect(calls.filter((call) => call.url.pathname === '/files/get_image')).toHaveLength(20)
    expect(issue.markdown).toContain('（图片 20） （图片未下载：超出数量或大小限制） （图片未下载：超出数量或大小限制）')
  })

  it('follows https redirects without credentials and refuses anything else', async () => {
    const redirect = (location: string) => () => new Response(null, { status: 302, headers: { location } })
    const { calls, headers, fetcher } = server({
      'https://file.tapd.cn/a': redirect('https://cos.example.com/a'),
      'https://cos.example.com/a': () => image(PNG),
      'https://file.tapd.cn/plain': redirect('http://cos.example.com/a'),
      'https://file.tapd.cn/userinfo': redirect('https://user:pw@cos.example.com/a'),
      'https://file.tapd.cn/loop': redirect('/loop'),
      'https://file.tapd.cn/html': () => new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }),
      'https://file.tapd.cn/text': () => image(new TextEncoder().encode('not an image'), 'application/octet-stream'),
      'https://file.tapd.cn/bmp': () => image(new Uint8Array([66, 77, 0, 0, 0, 0]), 'image/bmp'),
      'https://file.tapd.cn/large': () => new Response(PNG, { headers: { 'content-type': 'image/png', 'content-length': String(MAX_ATTACHMENT_BYTES + 1) } }),
      'https://file.tapd.cn/gone': () => new Response('gone', { status: 404 })
    })
    expect([...(await downloadImage('https://file.tapd.cn/a', signal, fetcher)).subarray(0, 4)]).toEqual([137, 80, 78, 71])
    expect(calls.map((call) => headers(call).has('authorization') || headers(call).has('cookie'))).toEqual([false, false])
    await expect(downloadImage('http://file.tapd.cn/a', signal, fetcher)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(downloadImage('https://file.tapd.cn/plain', signal, fetcher)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(downloadImage('https://file.tapd.cn/userinfo', signal, fetcher)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(downloadImage('https://file.tapd.cn/loop', signal, fetcher)).rejects.toMatchObject({ code: 'request-failed' })
    for (const path of ['html', 'text', 'bmp', 'gone']) {
      await expect(downloadImage(`https://file.tapd.cn/${path}`, signal, fetcher), path).rejects.toMatchObject({ code: 'request-failed' })
    }
    await expect(downloadImage('https://file.tapd.cn/large', signal, fetcher)).rejects.toMatchObject({ code: 'response-too-large' })
  })
})

describe('TAPD images in synced comments', () => {
  it('lists a comment\'s images by path and fetches one when Antumi asks', async () => {
    const { calls, fetcher } = server({
      ...api,
      'https://api.tapd.cn/comments': comments('<p>Shot <img src="/tfl/captures/c.png" alt="c"> and <img src="https://evil.example/x.png"></p>'),
      'https://api.tapd.cn/files/get_image': (url) => link(url.searchParams.get('image_path') ?? '', signed('a')),
      'https://file.tapd.cn/attachments/tmp_download/a': () => image(PNG)
    })
    const source = tapdSource(() => new TapdClient(token, fetcher, async () => {}))
    const credential = { kind: 'token', payload: { token } }
    const page = await source.comments?.({ workspace: `30000001,${ws}` }, credential, `story-${storyId}`, signal, { checkpoint: { createdAt: 0, ids: [] }, continuation: null })
    const comment = page?.comments[0]
    expect(comment?.markdown).toBe('Shot （图片 1） and [图片](<https://evil.example/x.png>)')
    expect(comment?.images).toEqual([{ id: '/tfl/captures/c.png', name: 'c.png' }])

    const fetched = await source.image?.({ workspace: `30000001,${ws}` }, credential, `story-${storyId}`, '/tfl/captures/c.png', signal)
    expect(fetched?.name).toBe('c.png')
    expect([...(fetched?.bytes ?? []).slice(0, 4)]).toEqual([137, 80, 78, 71])
    // The item's long ID names its project, which is where TAPD keeps the image.
    expect(calls.find((call) => call.url.pathname === '/files/get_image')?.url.searchParams.get('workspace_id')).toBe(ws)

    const before = calls.length
    for (const id of ['https://evil.example/x.png', '/img/logo.png', 'https://www.tapd.cn/tfl/captures/c.png']) {
      await expect(source.image?.({ workspace: ws }, credential, `story-${storyId}`, id, signal), id).rejects.toMatchObject({ code: 'not-found' })
    }
    expect(calls.length).toBe(before)
  })
})
