import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

// How pdf.js is made to run in a viewer's frame, which has no network, no WebAssembly and only
// classic scripts. Everything it would fetch is bundled, and what it could not run is taken out.
const pdfjs = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))

// Files pdf.js asks for by name, as base64 broken into lines (atob skips the breaks). Its Liberation
// fonts are left out: they are under the GPL, and Helvetica and Arial have a system font to stand in.
const DATA = { cMapUrl: ['cmaps', /\.bcmap$/], standardFontDataUrl: ['standard_fonts', /\.pfb$/] }
const LICENSES = ['LICENSE', 'cmaps/LICENSE', 'standard_fonts/LICENSE_FOXIT']
const WORKER_LICENSES = ['LICENSE', 'wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_PDFJS_OPENJPEG', 'wasm/LICENSE_JBIG2', 'wasm/LICENSE_PDFJS_JBIG2']
const DECODERS = ['openjpeg_nowasm_fallback.js', 'jbig2_nowasm_fallback.js']

const readText = (name) => readFile(path.join(pdfjs, name), 'utf8')
// Kept in the bundle by esbuild, since the packages' own licence files are not in the ZIP.
const licenseComment = async (names) => (await Promise.all(names.map(async (name) => `/*! pdfjs-dist ${name}\n${(await readText(name)).trim().replaceAll('*/', '* /')}\n*/\n`))).join('')

async function dataModule() {
  const kinds = []
  for (const [kind, [folder, pattern]] of Object.entries(DATA)) {
    const names = (await readdir(path.join(pdfjs, folder))).filter((name) => pattern.test(name)).sort()
    const files = await Promise.all(names.map(async (name) => {
      const base64 = (await readFile(path.join(pdfjs, folder, name))).toString('base64')
      return `${JSON.stringify(name)}: \`\n${base64.replace(/.{1,160}/g, '$&\n')}\``
    }))
    kinds.push(`${kind}: {\n${files.join(',\n')}\n}`)
  }
  return `${await licenseComment(LICENSES)}export const DATA = {\n${kinds.join(',\n')}\n}\n`
}

// An edit that no longer fits means pdf.js changed underneath: look at it again.
export function edit(source, pattern, replacement, times) {
  let found = 0
  const edited = source.replace(pattern, (...match) => { found++; return typeof replacement === 'function' ? replacement(...match) : replacement })
  if (found !== times) throw new Error(`pdf.js changed: expected ${times} of ${pattern}, found ${found}`)
  return edited
}

const RUNTIME_IMPORT = /import\(\s*\/\*webpackIgnore: true\*\/\s*\/\*@vite-ignore\*\/\s*([^;]+?)\)(?=;)/g
// core-js looks for the global object under every name first; this last resort is never reached.
const GLOBAL_BY_EVAL = /Function\('return this'\)\(\)/g

const EDITS = {
  'legacy/build/pdf.mjs': (source) => edit(edit(source, GLOBAL_BY_EVAL, 'undefined', 1), RUNTIME_IMPORT, "Promise.reject(new Error('Not bundled'))", 1),
  'legacy/web/pdf_viewer.mjs': (source) => edit(edit(source, GLOBAL_BY_EVAL, 'undefined', 1), RUNTIME_IMPORT, "Promise.reject(new Error('Not bundled'))", 1),
  // The image decoders come as WebAssembly and as plain scripts: the scripts are bundled.
  'legacy/build/pdf.worker.mjs': async (source) => [
    await licenseComment(WORKER_LICENSES),
    ...DECODERS.map((name, i) => `import decoder${i} from 'pdfjs-dist/wasm/${name}';\n`),
    `const bundledDecoders = { ${DECODERS.map((name, i) => `${JSON.stringify(name)}: decoder${i}`).join(', ')} };\n`,
    edit(edit(source, GLOBAL_BY_EVAL, 'undefined', 1), RUNTIME_IMPORT, '{ default: bundledDecoders[this._noWasmFilename] }', 1)
  ].join('')
}

export default [{
  name: 'pdfjs-offline',
  setup(build) {
    // Without them pdf.js takes the paths it has for browsers that lack WebAssembly, and none of those for Node.
    build.initialOptions.define = { ...build.initialOptions.define, WebAssembly: 'undefined', process: 'undefined', 'import.meta.url': '""' }
    build.onResolve({ filter: /^pdfjs-data$/ }, ({ path: name }) => ({ path: name, namespace: 'pdfjs-data' }))
    build.onLoad({ filter: /.*/, namespace: 'pdfjs-data' }, async () => ({ contents: await dataModule(), loader: 'js' }))
    build.onLoad({ filter: /[\\/]pdfjs-dist[\\/]legacy[\\/].*\.mjs$/ }, async ({ path: file }) => {
      const change = EDITS[path.relative(pdfjs, file).replaceAll('\\', '/')]
      return change && { contents: await change(await readFile(file, 'utf8')), loader: 'js' }
    })
  }
}]
