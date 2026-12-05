import { MAX_TASK_IMAGES } from '@antumi/plugin-sdk'
import { toMarkdown, type ImageNote } from './tapd-markdown.js'
import { WEB } from './tapd-url.js'

// A picture pasted into TAPD's rich text, known by the path the get_image API takes.
export type TapdImage = { path: string, name: string }
// shown: in Antumi's images, now or from a later fetch. skipped: past the count or size limit.
export type ImageOutcome = 'shown' | 'failed' | 'skipped'

const HOSTS = new Set(['www.tapd.cn', 'tapd.cn'])
const MAX_PATH = 500

// The path of an image TAPD hosts, or null: other sites' images are never fetched.
export function tapdImagePath(src: string): string | null {
  let url: URL
  try { url = new URL(src.trim(), `${WEB}/`) } catch { return null }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password || url.port) return null
  let path: string
  try { path = decodeURI(url.pathname) } catch { return null }
  const segments = path.split('/')
  return path.length <= MAX_PATH && /^\/tfl\/[^\0-\x1f\\]+$/.test(path) && !segments.includes('..') && !segments.includes('.') ? path : null
}

export function imageName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).slice(-120) || 'image'
}

// TAPD's images in the order the text shows them, each once.
export function findImages(htmls: readonly string[]): TapdImage[] {
  const found = new Map<string, TapdImage>()
  const collect: ImageNote = (src) => {
    const path = tapdImagePath(src)
    if (path && !found.has(path)) found.set(path, { path, name: imageName(path) })
    return ''
  }
  for (const html of htmls) toMarkdown(html, collect)
  return [...found.values()]
}

function otherImage(src: string, alt: string): string {
  let url: URL
  try { url = new URL(src.trim()) } catch { return '（图片）' }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '（图片）'
  const label = alt.replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[\\[\]]/g, '\\$&')
  return `[图片${label ? `：${label}` : ''}](<${url.href.replace(/[<>\s]/g, encodeURIComponent)}>)`
}

// One rendering's notes: a shown image is numbered as Antumi lists it, others say what became of them.
export function imageNotes(outcome: (path: string) => ImageOutcome | undefined): ImageNote {
  const numbers = new Map<string, number>()
  return (src, alt) => {
    const path = tapdImagePath(src)
    if (path === null) return otherImage(src, alt)
    const result = outcome(path) ?? 'skipped'
    if (result === 'failed') return '（图片未能下载）'
    if (result === 'skipped') return '（图片未下载：超出数量或大小限制）'
    const number = numbers.get(path) ?? numbers.size + 1
    numbers.set(path, number)
    return `（图片 ${number}）`
  }
}

// A comment lists its images for Antumi to fetch when it hands the comment on; the note numbers them alike.
export function commentImages(html: string): { images: TapdImage[], notes: ImageNote } {
  const images = findImages([html]).slice(0, MAX_TASK_IMAGES)
  const listed = new Set(images.map((image) => image.path))
  return { images, notes: imageNotes((path) => listed.has(path) ? 'shown' : 'skipped') }
}
