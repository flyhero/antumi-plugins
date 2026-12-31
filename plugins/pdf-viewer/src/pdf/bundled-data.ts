import { DATA } from 'pdfjs-data'

// Character maps and the standard fonts, which pdf.js would otherwise fetch.
export class BundledData {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const files = DATA[kind]
    const base64 = files && Object.hasOwn(files, filename) ? files[filename] : undefined
    if (base64 === undefined) throw new Error(`No bundled ${kind} ${filename}`)
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
  }
}
