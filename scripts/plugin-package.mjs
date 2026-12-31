import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { zipSync, strToU8 } from 'fflate'
import { frameDirectory, iconFileProblem, isIconFile, viewerEntries } from '../market/manifest-contract.mjs'

export const root = fileURLToPath(new URL('../', import.meta.url))

// The manifest schema of the SDK the plugin itself depends on: plugins may use different versions, and
// one plugin moving to a newer SDK must not change what another's ZIP holds.
async function manifestSchema(directory) {
  const sdk = [directory, root].map((base) => path.join(base, 'node_modules/@antumi/plugin-sdk')).find((candidate) => existsSync(candidate))
  if (!sdk) throw new Error('@antumi/plugin-sdk is not installed: run npm ci')
  const { exports } = JSON.parse(await readFile(path.join(sdk, 'package.json'), 'utf8'))
  return (await import(pathToFileURL(path.join(sdk, exports['.'].import)).href)).PluginManifest
}

export async function pluginPackage(slug) {
  if (typeof slug !== 'string' || !/^[a-z][a-z0-9-]*$/.test(slug)) throw new Error('Expected a plugin slug')
  const directory = path.join(root, 'plugins', slug)
  const pkg = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'))
  const raw = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'))
  const manifest = (await manifestSchema(directory)).parse(raw)
  // The schema drops what it does not know, and the ZIP gets the parsed manifest: an SDK older than
  // a field would ship the plugin without it, as writeback once went out unseen.
  const lost = droppedFields(raw, manifest)
  if (lost.length) throw new Error(`The SDK used to package does not know manifest fields ${lost.join(', ')}; update it`)
  if (pkg.version !== manifest.version) throw new Error('Package and manifest versions must match')
  if (!/^[a-z][a-z0-9-]*$/.test(pkg.name)) throw new Error('Package name must be a safe ZIP filename')
  // A plugin of file viewers alone has no backend.
  if (manifest.entry ? manifest.entry.main !== 'main.mjs' : !viewerEntries(manifest).length) throw new Error('Expected main.mjs entry')
  return { directory, pkg, manifest, archive: `${pkg.name}-${pkg.version}.zip` }
}

export function droppedFields(raw, parsed, at = '') {
  if (Array.isArray(raw)) return Array.isArray(parsed) ? raw.flatMap((item, index) => droppedFields(item, parsed[index], `${at}[${index}]`)) : []
  if (!raw || typeof raw !== 'object') return []
  if (!parsed || typeof parsed !== 'object') return [at]
  return Object.keys(raw).flatMap((key) => (Object.hasOwn(parsed, key) ? droppedFields(raw[key], parsed[key], at ? `${at}.${key}` : key) : [at ? `${at}.${key}` : key]))
}

export async function releasePackage(tag) {
  const match = /^([a-z][a-z0-9-]*)-v(.+)$/.exec(tag ?? '')
  if (!match) throw new Error('Expected <plugin>-v<version> release tag')
  const plugin = await pluginPackage(match[1])
  if (match[2] !== plugin.pkg.version) throw new Error('Release tag, package and manifest versions must match')
  return { ...plugin, tag, prerelease: plugin.pkg.version.includes('-') }
}

// A file viewer whose entry is word/index.html is built from src/word: page.ts and page.css, and worker.ts
// if there is one, are bundled under the same names; HTML and images beside them are taken as they are.
// A library that needs changes to run in a frame gets them from esbuild plugins, the default export of the
// file package.json names in bundlePlugins.
const VIEWER_BUNDLES = ['page.ts', 'page.css', 'worker.ts']
const VIEWER_STATIC = /\.(?:html|svg|png|jpg|webp|gif)$/

export async function viewerFiles({ directory, pkg, manifest }) {
  const files = {}
  const plugins = pkg.bundlePlugins ? (await import(pathToFileURL(path.join(directory, pkg.bundlePlugins)).href)).default : []
  for (const folder of [...new Set(viewerEntries(manifest).map(frameDirectory))].sort()) {
    if (!folder) throw new Error('A file viewer needs its HTML in a directory of its own')
    const source = path.join(directory, 'src', folder)
    const names = (await readdir(source)).sort()
    for (const name of names) if (VIEWER_STATIC.test(name)) files[folder + name] = new Uint8Array(await readFile(path.join(source, name)))
    // Frames run classic scripts alone. Never minified: the market refuses code it cannot read.
    const { outputFiles } = await build({
      entryPoints: VIEWER_BUNDLES.filter((name) => names.includes(name)).map((name) => path.join(source, name)),
      absWorkingDir: directory, outdir: path.join(directory, 'dist/plugin', folder), write: false, alias: pkg.bundleAlias, plugins,
      bundle: true, platform: 'browser', format: 'iife', target: 'chrome130'
    })
    for (const file of outputFiles.sort((a, b) => (a.path < b.path ? -1 : 1))) files[folder + path.basename(file.path)] = file.contents
  }
  return files
}

// What the ZIP holds, in order: the manifest, the bundled entry if there is one, the icon file the manifest
// names (read from the same path under the plugin's directory and held to the checks the market and app
// apply), and the viewers' files.
export async function packageFiles({ directory, manifest, main, viewers = {} }) {
  const files = { 'manifest.json': strToU8(JSON.stringify(manifest, null, 2) + '\n'), ...(main ? { 'main.mjs': main } : {}) }
  const file = manifest.icon?.file
  if (file !== undefined) {
    if (!isIconFile(manifest.icon)) throw new Error(`icon.file ${file} must be an .svg or .png path inside the plugin`)
    const bytes = new Uint8Array(await readFile(path.join(directory, file)))
    const problem = iconFileProblem(file, bytes)
    if (problem) throw new Error(`icon file ${file} ${problem}`)
    files[file] = bytes
  }
  return { ...files, ...viewers }
}

// Rebuilding identical inputs must preserve the archive checksum.
export const zipPackage = (files) => zipSync(files, { mtime: new Date(1980, 0, 1) })
