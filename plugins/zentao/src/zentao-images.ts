import TurndownService from 'turndown'

// A picture in ZenTao rich text that lives on the site, by the address it is read from: its file
// id, read through the REST API, or a path under data/upload some editors paste in. The key names
// it stably, so the same file twice is fetched once.
export type ZentaoImage = { key: string; url: string }

const ID = '([1-9][0-9]{0,9})'
const EXTENSION = '(?:\\.[A-Za-z0-9]{1,10})?'
// {123.png}: how ZenTao stores an editor image; a body saved through the API may keep it encoded.
const PLACEHOLDER = new RegExp(`^\\{${ID}${EXTENSION}\\}$`)
// file-read-123.png on a site using PATH_INFO links.
const PATH_LINK = new RegExp(`^(?:index\\.php/)?file-(?:read|download)-${ID}(?:-[^/]*)?${EXTENSION}$`)
const API_LINK = new RegExp(`^api\\.php/v1/files/${ID}$`)
// data/upload/<company>/<yyyymm>/<name>, stored without its extension.
const UPLOAD = /^data\/upload\/([1-9][0-9]{0,9}\/[0-9]{6}\/[A-Za-z0-9_-]{1,100}(?:\.[A-Za-z0-9]{1,10})?)$/

// Where ZenTao itself is served: the API base without api.php/v1.
export function webRoot(apiBase: string): URL {
  const root = new URL(apiBase)
  root.pathname = root.pathname.replace(/api\.php\/v1\/?$/, '')
  root.search = ''
  root.hash = ''
  return root
}

function decoded(value: string): string {
  try { return decodeURIComponent(value) } catch { return value }
}

// Which file on the site an <img> shows, or null for anything else: another site's image, a
// page of the site that is not a file, a data: URI. Only these keys are ever fetched.
export function imageKey(src: string, apiBase: string): string | null {
  const text = src.trim()
  const placeholder = PLACEHOLDER.exec(decoded(text))
  if (placeholder) return `file:${placeholder[1]}`
  const root = webRoot(apiBase)
  let url: URL
  try { url = new URL(text, root) } catch { return null }
  if (url.origin !== root.origin || url.username || url.password || !url.pathname.startsWith(root.pathname)) return null
  const rest = url.pathname.slice(root.pathname.length)
  if (rest === 'index.php' || rest === '') {
    const id = url.searchParams.get('fileID') ?? ''
    const read = url.searchParams.get('m') === 'file' && ['read', 'download'].includes(url.searchParams.get('f') ?? '')
    return read && /^[1-9][0-9]{0,9}$/.test(id) ? `file:${id}` : null
  }
  const byId = PATH_LINK.exec(rest) ?? API_LINK.exec(rest)
  if (byId) return `file:${byId[1]}`
  const upload = UPLOAD.exec(rest)
  return upload ? `upload:${upload[1]}` : null
}

// The address a key is read from. Checked again here: a key can come back from Antumi.
export function imageUrl(key: string, apiBase: string): string | null {
  const file = /^file:([1-9][0-9]{0,9})$/.exec(key)
  if (file) return `${apiBase}/files/${file[1]}`
  const upload = /^upload:(.+)$/.exec(key)
  if (!upload || !UPLOAD.test(`data/upload/${upload[1]}`)) return null
  return new URL(`data/upload/${upload[1]}`, webRoot(apiBase)).href
}

export function zentaoImage(src: string, apiBase: string): ZentaoImage | null {
  const key = imageKey(src, apiBase)
  const url = key ? imageUrl(key, apiBase) : null
  return key && url ? { key, url } : null
}

// What an <img> becomes in the text, given its src.
export type ImageText = (src: string) => string

function converter(image: ImageText): TurndownService {
  const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' })
  service.remove(['script', 'style', 'iframe'])
  service.addRule('image', { filter: 'img', replacement: (_content, node) => image(node.getAttribute('src') ?? '') })
  return service
}

export function htmlToMarkdown(html: string, image: ImageText): string {
  return converter(image).turndown(html)
}

// The srcs of the images in some rich text, in reading order.
export function imageSources(html: string): string[] {
  const sources: string[] = []
  if (/<img\b/i.test(html)) converter((src) => { sources.push(src); return '' }).turndown(html)
  return sources
}

// Antumi does not show markdown images, and a site's own files need a login: an image is named
// in the text and travels apart. One left on another site stays a link.
export function otherImage(src: string, apiBase: string): string {
  let url: URL
  try { url = new URL(src.trim(), webRoot(apiBase)) } catch { return '（图片）' }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '（图片）'
  return `[图片](<${url.href.replace(/[<>\s]/g, encodeURIComponent)}>)`
}

export function rasterType(bytes: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | null {
  const prefix = Buffer.from(bytes.subarray(0, 12))
  if (prefix.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg'
  if (/^(GIF87a|GIF89a)/.test(prefix.toString('ascii'))) return 'gif'
  if (prefix.toString('ascii', 0, 4) === 'RIFF' && prefix.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  return null
}

export function imageName(label: string, bytes: Uint8Array): string {
  const type = rasterType(bytes)
  return type ? `${label}.${type}` : label
}
