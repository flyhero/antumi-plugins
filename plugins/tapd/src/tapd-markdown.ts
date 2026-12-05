import TurndownService from 'turndown'
import { WEB } from './tapd-url.js'

// What an <img> becomes in the text: Antumi never shows a Markdown image, so each is a note.
export type ImageNote = (src: string, alt: string) => string

const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' })
service.remove(['script', 'style', 'iframe'])
// Turndown runs synchronously, so the note of the call in progress is safe to keep here.
let note: ImageNote = () => '（图片）'
service.addRule('image', { filter: 'img', replacement: (_content, node) => note(node.getAttribute('src') ?? '', node.getAttribute('alt') ?? '') })

// Links in rich text point at TAPD by path.
export function toMarkdown(html: string, notes: ImageNote): string {
  const previous = note
  note = notes
  try {
    return service.turndown(html.replace(/(<a\b[^>]*?\bhref=)(["'])\/(?!\/)/gi, `$1$2${WEB}/`)).trim()
  } finally {
    note = previous
  }
}
