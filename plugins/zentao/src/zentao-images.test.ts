import { describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENT_BYTES, MAX_TASK_IMAGES } from '@antumi/plugin-sdk'
import { ZentaoClient } from './zentao-client.js'
import { downloadZentaoImage } from './zentao-image-download.js'
import { htmlToMarkdown, imageKey, imageSources, imageUrl, otherImage, webRoot } from './zentao-images.js'
import { zentaoSource } from './zentao-source.js'

const base = 'https://pm.example.com/zentao/api.php/v1'
const signal = new AbortController().signal
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])
type Call = { url: string; token: string | null; redirect: string | undefined }

function recorder(reply: (url: string, index: number) => Response) {
  const calls: Call[] = []
  const fetcher: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), token: new Headers(init?.headers).get('token'), redirect: init?.redirect })
    return reply(String(url), calls.length - 1)
  }
  return { fetcher, calls }
}

const image = () => new Response(png, { headers: { 'content-type': 'application/octet-stream' } })

describe('ZenTao image references', () => {
  it('reads the forms ZenTao rich text uses for its own files', () => {
    expect(webRoot(base).href).toBe('https://pm.example.com/zentao/')
    expect(imageKey('{12.png}', base)).toBe('file:12')
    expect(imageKey('%7B12.png%7D', base)).toBe('file:12')
    expect(imageKey('{12}', base)).toBe('file:12')
    expect(imageKey('/zentao/index.php?m=file&f=read&t=png&fileID=12', base)).toBe('file:12')
    expect(imageKey('index.php?m=file&f=download&fileID=12', base)).toBe('file:12')
    expect(imageKey('/zentao/file-read-12.png', base)).toBe('file:12')
    expect(imageKey('https://pm.example.com/zentao/api.php/v1/files/12', base)).toBe('file:12')
    // The reported case: a pasted screenshot by its path on disk, stored without an extension.
    expect(imageKey('https://pm.example.com/zentao/data/upload/1/202612/01102717027088ae', base)).toBe('upload:1/202612/01102717027088ae')
    expect(imageKey('/zentao/data/upload/1/202612/01102717027088ae', base)).toBe('upload:1/202612/01102717027088ae')
    expect(imageKey('data/upload/1/202612/01102717027088ae.png', base)).toBe('upload:1/202612/01102717027088ae.png')
  })

  it('never takes another site, another port, a path outside ZenTao or a data URI for its file', () => {
    for (const src of [
      'https://evil.example/zentao/data/upload/1/202612/01102717027088ae', 'https://pm.example.com:8443/zentao/file-read-12.png',
      'http://pm.example.com/zentao/file-read-12.png', 'https://u:p@pm.example.com/zentao/file-read-12.png',
      '/other/data/upload/1/202612/01102717027088ae', '/zentao/data/upload/1/202612/../../../config/my.php',
      '/zentao/data/upload/1/202612/%2e%2e', '/zentao/index.php?m=user&f=read&fileID=12', '/zentao/index.php?m=file&f=read&fileID=0',
      'data:image/png;base64,iVBORw0KGgo=', 'javascript:alert(1)', '', '{12.png'
    ]) expect(imageKey(src, base)).toBeNull()
  })

  it('reads a file through the REST API and a pasted path straight from the site', () => {
    expect(imageUrl('file:12', base)).toBe(`${base}/files/12`)
    expect(imageUrl('upload:1/202612/01102717027088ae', base)).toBe('https://pm.example.com/zentao/data/upload/1/202612/01102717027088ae')
    expect(imageUrl('upload:1/202612/../../x', base)).toBeNull()
    expect(imageUrl('https://evil.example/x.png', base)).toBeNull()
  })

  it('names an image in the text instead of leaving markdown image syntax', () => {
    const html = '<p>见图 <img src="https://pm.example.com/zentao/data/upload/1/202612/01102717027088ae" title="点击查看原图" alt="image.png" /> 和 <img src="https://cdn.example/x y.png"></p>'
    expect(imageSources(html)).toEqual(['https://pm.example.com/zentao/data/upload/1/202612/01102717027088ae', 'https://cdn.example/x y.png'])
    const text = htmlToMarkdown(html, (src) => imageKey(src, base) ? '（图片 1）' : otherImage(src, base))
    expect(text).toBe('见图 （图片 1） 和 [图片](<https://cdn.example/x%20y.png>)')
    expect(text).not.toContain('![')
    expect(otherImage('data:image/png;base64,AAAA', base)).toBe('（图片）')
  })
})

describe('ZenTao image download', () => {
  it('sends the token to the ZenTao site only, and follows a redirect elsewhere without it', async () => {
    const { fetcher, calls } = recorder((_url, index) => index === 0
      ? new Response(null, { status: 302, headers: { location: 'https://files.example/a.png?sig=1' } })
      : new Response(png, { headers: { 'content-type': 'image/png' } }))
    expect(await downloadZentaoImage(`${base}/files/12`, base, 'secret', signal, fetcher)).toEqual(Buffer.from(png))
    expect(calls).toEqual([
      { url: `${base}/files/12`, token: 'secret', redirect: 'manual' },
      { url: 'https://files.example/a.png?sig=1', token: null, redirect: 'manual' }
    ])
  })

  it('refuses plain-http or credentialed redirects from an https site', async () => {
    for (const location of ['http://files.intra/a.png', 'https://u:p@files.example/a.png', 'file:///etc/passwd']) {
      const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 302, headers: { location } }))
      await expect(downloadZentaoImage(`${base}/files/12`, base, 'secret', signal, fetcher)).rejects.toMatchObject({ code: 'forbidden' })
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
  })

  it('reports a missing file, and refuses the page ZenTao answers with for a file the account may not see', async () => {
    await expect(downloadZentaoImage(`${base}/files/9`, base, 'secret', signal, async () => Response.json({ error: '未找到该文件' }, { status: 404 }))).rejects.toMatchObject({ code: 'not-found' })
    const denied = async () => Response.json({ result: 'success', message: '您无权访问该附件！' })
    await expect(downloadZentaoImage(`${base}/files/9`, base, 'secret', signal, denied)).rejects.toMatchObject({ code: 'request-failed' })
    // A web read link without a session ends on the login page.
    const login = recorder((_url, index) => index === 0
      ? new Response(null, { status: 302, headers: { location: '/zentao/index.php?m=user&f=login' } })
      : new Response('<html>', { headers: { 'content-type': 'text/html' } }))
    await expect(downloadZentaoImage(`${base}/files/9`, base, 'secret', signal, login.fetcher)).rejects.toMatchObject({ code: 'request-failed' })
  })

  it('bounds the size, checks the bytes and cuts the page ZenTao 18 appends to a PNG', async () => {
    const huge = async () => new Response(new Uint8Array(MAX_ATTACHMENT_BYTES + 128 * 1024))
    await expect(downloadZentaoImage(`${base}/files/9`, base, 'secret', signal, huge)).rejects.toMatchObject({ code: 'response-too-large' })
    await expect(downloadZentaoImage(`${base}/files/9`, base, 'secret', signal, async () => new Response('<?php'))).rejects.toMatchObject({ code: 'request-failed' })
    const trailer = Buffer.concat([png, Buffer.from('<html><body>Uncaught Error</body></html>')])
    expect(await downloadZentaoImage(`${base}/files/9`, base, 'secret', signal, async () => new Response(trailer))).toEqual(Buffer.from(png))
  })
})

describe('ZenTao issue images', () => {
  const steps = [
    '<p>步骤 <img src="/zentao/index.php?m=file&amp;f=read&amp;t=png&amp;fileID=2" /></p>',
    '<p><img src="https://pm.example.com/zentao/data/upload/1/202612/01102717027088ae" title="点击查看原图" alt="截图" /></p>',
    '<p>again <img src="{2.png}" /> other <img src="https://evil.example/a.png" /> gone <img src="{999.png}" /></p>'
  ].join('')
  const bug = { id: 1, title: 'Broken', status: 'active', steps, actions: { '7': { actor: 'ann', comment: '<p>see <img src="{3.png}" /></p>', date: '2026-12-01 10:00:00' } } }
  const site = (url: string) => url.endsWith('/bugs/1') ? Response.json(bug) : url.endsWith('/files/999') ? Response.json({ error: 'missing' }, { status: 404 }) : image()

  it('downloads the site\'s images once each, from the body and comments, and names them in the text', async () => {
    const { fetcher, calls } = recorder(site)
    const issue = await new ZentaoClient(base, 'secret', fetcher).issue('bug', '1', signal)
    expect(calls.map((call) => call.url)).toEqual([
      `${base}/bugs/1`, `${base}/files/2`, 'https://pm.example.com/zentao/data/upload/1/202612/01102717027088ae', `${base}/files/999`, `${base}/files/3`
    ])
    expect(calls.every((call) => call.token === 'secret')).toBe(true)
    expect(issue.images?.map((entry) => entry.name)).toEqual(['图片 1.png', '图片 2.png', '图片 3.png'])
    expect(issue.imagesDeferred).toBeUndefined()
    expect(issue.markdown).toContain('步骤 （图片 1）\n\n（图片 2）\n\nagain （图片 1） other [图片](<https://evil.example/a.png>) gone （图片未能下载）')
    expect(issue.markdown).toContain('see （图片 3）')
    expect(issue.markdown).not.toMatch(/!\[|点击查看原图|data\/upload/)
  })

  it('leaves the images for a later fetch when asked for the text alone', async () => {
    const { fetcher, calls } = recorder(site)
    const issue = await zentaoSource((url, key) => new ZentaoClient(url, key, fetcher))
      .fetch({ apiBase: base }, { kind: 'token', payload: { token: 'secret' } }, 'bug-1', signal, { images: false })
    expect(calls).toHaveLength(1)
    expect(issue).toMatchObject({ images: [], imagesDeferred: 4 })
    expect(issue.markdown).toContain('gone （图片 3）')
  })

  it('caps the images at the task limit and says the rest were not downloaded', async () => {
    const many = Array.from({ length: MAX_TASK_IMAGES + 2 }, (_, at) => `<img src="{${at + 1}.png}" />`).join('')
    const { fetcher, calls } = recorder((url) => url.endsWith('/tasks/1') ? Response.json({ id: 1, name: 'T', status: 'wait', desc: many }) : image())
    const issue = await new ZentaoClient(base, 'secret', fetcher).issue('task', '1', signal)
    expect(calls).toHaveLength(MAX_TASK_IMAGES + 1)
    expect(issue.images).toHaveLength(MAX_TASK_IMAGES)
    expect(issue.markdown.match(/图片太大或太多，没有下载/g)).toHaveLength(2)
  })

  it('gives a comment its images by id and fetches one only while the comment still shows it', async () => {
    const { fetcher, calls } = recorder(site)
    const client = new ZentaoClient(base, 'secret', fetcher)
    const comment = (await client.issue('bug', '1', signal, { images: false })).commentState?.comments[0]
    expect(comment).toMatchObject({ id: '7', markdown: 'see （图片 1）', images: [{ id: '7:file:3', name: '图片 1' }] })
    const source = zentaoSource(() => client)
    const credential = { kind: 'token' as const, payload: { token: 'secret' } }
    expect(await source.image?.({ apiBase: base }, credential, 'bug-1', '7:file:3', signal)).toMatchObject({ name: '图片 1.png' })
    expect(calls.at(-1)?.url).toBe(`${base}/files/3`)
    for (const id of ['7:file:2', '7:https://evil.example/a.png', '8:file:3', 'file:3']) {
      await expect(source.image?.({ apiBase: base }, credential, 'bug-1', id, signal)).rejects.toMatchObject({ code: 'not-found' })
    }
  })
})
