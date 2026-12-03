import { createHash } from 'node:crypto'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { fromHtml } from 'hast-util-from-html'
import type { Nodes as MarkdownNode } from 'mdast'
import type { Nodes as HtmlNode } from 'hast'

// An upload on the instance: `project` is a full path or, for /-/project/<id>/ links, a numeric id.
export type GitLabImage = { id: string; name: string; project: string; secret: string; filename: string }
type ImageLink = { url: string; name: string }
const MAX_REFERENCES = 100
const UPLOAD = /^\/uploads\/([0-9a-f]{16,64})\/([^/?#]+)$/i
const PROJECT_UPLOAD = /^\/(-\/project\/[1-9][0-9]*|[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)+)\/uploads\/([0-9a-f]{16,64})\/([^/?#]+)$/i

function htmlImages(html: string): ImageLink[] {
  const images: ImageLink[] = []
  const visit = (node: HtmlNode): void => {
    if (images.length >= MAX_REFERENCES) return
    if (node.type === 'element' && node.tagName === 'img' && typeof node.properties.src === 'string') {
      images.push({ url: node.properties.src, name: typeof node.properties.alt === 'string' ? node.properties.alt : '' })
    }
    if ('children' in node) node.children.forEach(visit)
  }
  visit(fromHtml(html, { fragment: true }))
  return images
}

function markdownImages(markdown: string): ImageLink[] {
  const root = fromMarkdown(markdown)
  const definitions = new Map<string, string>()
  const collect = (node: MarkdownNode): void => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url)
    if ('children' in node) node.children.forEach(collect)
  }
  collect(root)
  const images: ImageLink[] = []
  const visit = (node: MarkdownNode): void => {
    if (images.length >= MAX_REFERENCES) return
    if (node.type === 'image') images.push({ url: node.url, name: node.alt ?? '' })
    if (node.type === 'imageReference') {
      const url = definitions.get(node.identifier)
      if (url) images.push({ url, name: node.alt ?? '' })
    }
    if (node.type === 'html') images.push(...htmlImages(node.value).slice(0, MAX_REFERENCES - images.length))
    if ('children' in node) node.children.forEach(visit)
  }
  visit(root)
  return images
}

function decoded(value: string): string | null {
  try {
    const text = decodeURIComponent(value)
    return text && !/[/\\\0]/.test(text) && text !== '.' && text !== '..' ? text : null
  } catch {
    return null
  }
}

// Which upload a link points at, or null for anything else: other sites' images are never fetched.
function upload(link: string, base: string, project: string): Omit<GitLabImage, 'id' | 'name'> | null {
  const relative = UPLOAD.exec(link)
  if (relative) {
    const filename = decoded(relative[2] ?? '')
    return filename ? { project, secret: (relative[1] ?? '').toLowerCase(), filename } : null
  }
  let url: URL
  try {
    url = new URL(link, `${base}/`)
  } catch {
    return null
  }
  const root = new URL(`${base}/`)
  if (url.origin !== root.origin || url.username || url.password || !url.pathname.startsWith(root.pathname)) return null
  const match = PROJECT_UPLOAD.exec(url.pathname.slice(root.pathname.length - 1))
  const filename = match ? decoded(match[3] ?? '') : null
  if (!match || !filename) return null
  const owner = match[1] ?? ''
  return { project: owner.startsWith('-/project/') ? owner.slice('-/project/'.length) : owner, secret: (match[2] ?? '').toLowerCase(), filename }
}

// Uploads in a description or note. `/uploads/…` is relative to the project, not the instance.
export function gitlabImages(markdown: string, base: string, project: string): GitLabImage[] {
  const images = new Map<string, GitLabImage>()
  for (const link of markdownImages(markdown.slice(0, 50_000))) {
    const found = upload(link.url.trim(), base, project)
    if (!found) continue
    const id = createHash('sha256').update(`${found.project.toLowerCase()}/uploads/${found.secret}/${found.filename}`).digest('hex')
    const name = (link.name.trim() || found.filename).replace(/[\r\n\t]/g, ' ').slice(0, 120)
    if (!images.has(id)) images.set(id, { id, name, ...found })
  }
  return [...images.values()]
}

// Relative upload links mean nothing outside GitLab; the snapshot points them at the project.
export function absoluteUploads(markdown: string, base: string, project: string): string {
  return markdown.replace(/(\]\(\s*<?|\bsrc=["']|^\[[^\]\n]+\]:\s*<?)\/uploads\//gm, `$1${base}/${project}/uploads/`)
}
