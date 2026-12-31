import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strToU8, unzipSync } from 'fflate'
import { droppedFields, packageFiles, pluginPackage, releasePackage, viewerFiles, zipPackage } from './plugin-package.mjs'
import { baseManifest } from '../market/fixture-packages.mjs'
import { scanPackage } from '../market/scan.mjs'

test('resolves independent plugin versions and matching release tags', async () => {
  for (const slug of ['github', 'jira', 'linear', 'zentao', 'meegle', 'tapd', 'gitlab', 'cnb']) {
    const plugin = await pluginPackage(slug)
    const release = await releasePackage(`${slug}-v${plugin.pkg.version}`)
    assert.equal(release.manifest.id, `antumi.${slug}`)
    assert.equal(release.archive, `${plugin.pkg.name}-${plugin.pkg.version}.zip`)
    assert.equal(release.prerelease, false)
  }
})

test('rejects traversal, unknown plugins, unscoped tags and mismatched versions', async () => {
  for (const slug of ['../github', '/github', 'missing', '', undefined]) await assert.rejects(pluginPackage(slug))
  for (const tag of ['v1.0.0', 'github-v999.0.0', 'jira-v1.0.0-beta.1', '../github-v1.0.1']) await assert.rejects(releasePackage(tag))
})

test('keeps every manifest field, writeback included, in what is packaged', async () => {
  for (const slug of ['github', 'jira', 'linear', 'zentao', 'meegle', 'tapd', 'gitlab', 'cnb']) {
    const { manifest } = await pluginPackage(slug)
    assert.equal(manifest.contributes.sources[0].writeback, 1, slug)
  }
  assert.equal((await pluginPackage('zentao')).manifest.contributes.sources[0].writebackComment, false)
  assert.equal((await pluginPackage('gitlab')).manifest.contributes.sources[0].commentMentions, 1)
  const cnb = (await pluginPackage('cnb')).manifest.contributes.sources[0]
  assert.equal(cnb.commentSync, 1)
  assert.equal(cnb.commentMentions, 1)
  assert.deepEqual(cnb.writebackRules.done.presets.map((preset) => preset.value), ['closed'])
  assert.deepEqual(droppedFields({ a: 1, b: { c: [{ d: 1, e: 2 }] } }, { a: 1, b: { c: [{ d: 1 }] } }), ['b.c[0].e'])
})

test('packages the icon file the manifest names, deterministically, and only that', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'plugin-icon-'))
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path fill="#24292f" d="M0 0h1"/></svg>'
  await mkdir(path.join(directory, 'assets'))
  await writeFile(path.join(directory, 'assets/logo.svg'), svg)
  await writeFile(path.join(directory, 'bad.svg'), '<svg onload="x()"/>')
  await writeFile(path.join(directory, 'fake.png'), svg)
  const main = strToU8('export const ready = true\n')
  const manifest = { ...baseManifest(), icon: { file: 'assets/logo.svg' } }
  const files = await packageFiles({ directory, manifest, main })
  assert.deepEqual(Object.keys(files), ['manifest.json', 'main.mjs', 'assets/logo.svg'])
  const zip = zipPackage(files)
  assert.deepEqual(zip, zipPackage(await packageFiles({ directory, manifest, main })))
  assert.equal(new TextDecoder().decode(unzipSync(zip)['assets/logo.svg']), svg)
  // What the build packs is what the market scans and lists.
  assert.deepEqual(scanPackage(zip).indexEntry.icon, { data: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` })
  // No icon, or a path icon, packs the two files it always did.
  assert.deepEqual(Object.keys(await packageFiles({ directory, manifest: baseManifest(), main })), ['manifest.json', 'main.mjs'])
  assert.deepEqual(Object.keys(await packageFiles({ directory, manifest: { ...baseManifest(), icon: { path: 'M4 10h12' } }, main })), ['manifest.json', 'main.mjs'])
  await assert.rejects(packageFiles({ directory, manifest: { ...baseManifest(), icon: { file: 'bad.svg' } }, main }), /icon file bad\.svg has an on… event attribute/)
  await assert.rejects(packageFiles({ directory, manifest: { ...baseManifest(), icon: { file: 'fake.png' } }, main }), /not a PNG/)
  await assert.rejects(packageFiles({ directory, manifest: { ...baseManifest(), icon: { file: 'missing.svg' } }, main }), /ENOENT/)
  for (const file of ['../logo.svg', '/etc/logo.svg', 'assets\\logo.svg', 'logo.txt']) {
    await assert.rejects(packageFiles({ directory, manifest: { ...baseManifest(), icon: { file } }, main }), /must be an \.svg or \.png path inside the plugin/, file)
  }
})

test('packages the official file viewer plugin without a backend', async () => {
  const { directory, pkg, manifest, archive } = await pluginPackage('office-viewer')
  assert.equal(manifest.entry, undefined)
  assert.equal(archive, `${pkg.name}-${pkg.version}.zip`)
  assert.equal((await releasePackage(`office-viewer-v${pkg.version}`)).manifest.id, 'antumi.office-viewer')
  const files = await packageFiles({ directory, manifest, viewers: await viewerFiles({ directory, pkg, manifest }) })
  assert.deepEqual(Object.keys(files), [
    'manifest.json', 'icon.svg',
    'sheet/index.html', 'sheet/page.css', 'sheet/page.js', 'sheet/worker.js',
    'word/index.html', 'word/page.css', 'word/page.js'
  ])
  const { findings, indexEntry } = scanPackage(zipPackage(files))
  assert.deepEqual(findings.filter(({ severity }) => severity === 'block'), [])
  assert.deepEqual(indexEntry.fileExtensions, ['docx', 'xls', 'xlsm', 'xlsx'])
  assert.equal(indexEntry.code, true)
})

test('packages the PDF viewer with all that pdf.js would fetch, and nothing a frame refuses', async () => {
  const { directory, pkg, manifest } = await pluginPackage('pdf-viewer')
  const viewers = await viewerFiles({ directory, pkg, manifest })
  assert.deepEqual(Object.keys(viewers), ['pdf/index.html', 'pdf/page.css', 'pdf/page.js', 'pdf/worker.js'])
  // The app serves a viewer's directory up to 8 MiB.
  const size = Object.values(viewers).reduce((sum, bytes) => sum + bytes.length, 0)
  assert.ok(size <= 8 * 1024 * 1024, `${size} bytes`)
  const page = new TextDecoder().decode(viewers['pdf/page.js'])
  for (const name of ['UniGB-UCS2-H.bcmap', 'GBK-EUC-H.bcmap', 'FoxitSymbol.pfb']) assert.ok(page.includes(`"${name}": \``), name)
  assert.ok(!page.includes('LiberationSans-Regular.ttf": `'), 'a GPL font is bundled')
  const { findings, indexEntry } = scanPackage(zipPackage(await packageFiles({ directory, manifest, viewers })))
  assert.deepEqual(findings.filter(({ severity }) => severity === 'block'), [])
  assert.deepEqual(indexEntry.fileExtensions, ['pdf'])
})

test('bundles a viewer as readable classic scripts, the same each time', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'plugin-viewer-'))
  await mkdir(path.join(directory, 'src/text'), { recursive: true })
  await writeFile(path.join(directory, 'src/shared.ts'), "export const greeting: string = '你好'\n")
  await writeFile(path.join(directory, 'src/text/index.html'), '<script src="page.js"></script>')
  await writeFile(path.join(directory, 'src/text/page.ts'), "import { greeting } from '../shared'\nimport { name } from 'renamed'\ndocument.title = greeting + name\n")
  await writeFile(path.join(directory, 'src/text/name.ts'), "export const name = 'aliased'\n")
  await writeFile(path.join(directory, 'src/text/name.test.ts'), 'throw new Error()\n')
  const viewer = (entry) => ({ directory, pkg: { bundleAlias: { renamed: './src/text/name.ts' } }, manifest: { contributes: { fileViewers: [{ id: 'text', title: 'Text', extensions: ['abc'], entry }] } } })
  const files = await viewerFiles(viewer('text/index.html'))
  assert.deepEqual(Object.keys(files), ['text/index.html', 'text/page.js'])
  const script = new TextDecoder().decode(files['text/page.js'])
  assert.match(script, /^(?:"use strict";\n)?\(\(\) => \{\n/)
  assert.match(script, /aliased/)
  assert.doesNotMatch(script, new RegExp(directory))
  assert.deepEqual(await viewerFiles(viewer('text/index.html')), files)
  await assert.rejects(viewerFiles(viewer('index.html')), /directory of its own/)
  assert.deepEqual(await viewerFiles({ directory, pkg: {}, manifest: baseManifest() }), {})
})
