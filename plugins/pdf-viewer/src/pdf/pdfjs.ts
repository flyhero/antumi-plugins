import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'

// pdf_viewer.mjs takes the library from this global when it loads, so this comes before it.
Object.assign(globalThis, { pdfjsLib: pdfjs })

export { pdfjs }
