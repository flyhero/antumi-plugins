import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SubmissionError, buildEntry, compareVersions, entryFrom, insertEntry, manifestOf, pickAsset, shorten } from './entry.mjs'
import { validateIndex } from './index.mjs'
import { RULE_SET, scanPackage } from './scan.mjs'
import { sha256 } from './release-asset.mjs'
import { entryFor, fakeTaggedRelease, versionOf } from './market-fixtures.mjs'

const described = { name: 'Demo', description: '演示插件。', translations: { en: { description: 'A demo plugin.' } } }
const pkg = (version = '1.0.0', manifest = {}, files) => versionOf(version, { files, manifest: { ...described, ...manifest } })
const build = (bytes, { repository = 'acme/plugins', tag = 'v1.0.0', asset = 'demo-1.0.0.zip', manifest } = {}) =>
  entryFrom({ repository, tag, asset, bytes, report: scanPackage(bytes), manifest: manifest ?? manifestOf(bytes), today: '2026-12-18' })
const refusal = (fn, pattern) => assert.throws(fn, (error) => error instanceof SubmissionError && pattern.test(error.message))

test('builds a valid entry from the manifest and the scan', () => {
  const bytes = pkg()
  const { entry, notes } = build(bytes)
  assert.deepEqual(entry, {
    id: 'acme.demo', name: 'Demo', description: '演示插件。', descriptionEn: 'A demo plugin.', author: 'acme', repository: 'acme/plugins',
    tag: 'v1.0.0', version: '1.0.0', asset: 'demo-1.0.0.zip', sha256: sha256(bytes), code: true, contributes: ['sources'],
    access: { antumi: [], network: ['https://api.acme.dev'], files: [], processes: [] }, scanned: { at: '2026-12-18', rules: RULE_SET }
  })
  assert.deepEqual(notes, [])
  assert.deepEqual(Object.keys(entry), Object.keys(entryFor(bytes, 'v1.0.0')).filter((k) => k in entry))
  // The scan of the release agrees with the entry, as the pull request check will.
  assert.equal(scanPackage(bytes, { indexEntry: entry }).verdict, 'clean')
})

test('records a tag prefix only when the tag is neither the version nor v + version', () => {
  assert.equal(build(pkg(), { tag: '1.0.0' }).entry.tagPrefix, undefined)
  assert.equal(build(pkg(), { tag: 'v1.0.0' }).entry.tagPrefix, undefined)
  const prefixed = build(pkg(), { tag: 'demo-v1.0.0' }).entry
  assert.equal(prefixed.tagPrefix, 'demo-v')
  assert.equal(prefixed.tag, 'demo-v1.0.0')
  assert.equal(build(pkg(), { tag: 'release/1.0.0' }).entry.tagPrefix, 'release/')
  refusal(() => build(pkg(), { tag: 'v1.0.1' }), /does not end with the manifest's version 1\.0\.0/)
  refusal(() => build(pkg(), { tag: 'demo-v1.0.0-beta' }), /does not end/)
})

test('falls back to the description for English and keeps the index limits', () => {
  const plain = build(pkg('1.0.0', { translations: null }))
  assert.equal(plain.entry.descriptionEn, '演示插件。')
  assert.match(plain.notes[0], /no translations\.en\.description/)
  const long = '这是一句话。'.repeat(80)
  const cut = build(pkg('1.0.0', { description: long, translations: { en: { description: 'x'.repeat(900) } } }))
  assert.ok(cut.entry.description.length <= 400 && cut.entry.description.endsWith('。'))
  assert.equal(cut.entry.descriptionEn, `${'x'.repeat(399)}…`)
  assert.ok(cut.notes.some((n) => /shortened/.test(n)))
  assert.equal(shorten('short'), 'short')
})

test('copies the manifest icon, solid or not, and leaves it out when there is none', () => {
  assert.deepEqual(build(pkg('1.0.0', { icon: { path: 'M4 5h12' } })).entry.icon, { path: 'M4 5h12' })
  assert.deepEqual(build(pkg('1.0.0', { icon: { path: 'M4 5h12z', fill: true } })).entry.icon, { path: 'M4 5h12z', fill: true })
  assert.deepEqual(build(pkg('1.0.0', { icon: { path: 'M4 5h12', fill: false } })).entry.icon, { path: 'M4 5h12' })
  assert.ok(!('icon' in build(pkg()).entry))
})

test('carries a shipped icon file as a data URL the index accepts and the scan agrees with', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#1868db" d="M0 0h24v24H0z"/></svg>'
  const bytes = pkg('1.0.0', { icon: { file: 'logo.svg' } }, { 'logo.svg': svg })
  const { entry } = build(bytes)
  assert.deepEqual(entry.icon, { data: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` })
  assert.deepEqual(validateIndex({ version: 1, plugins: [entry], flagged: [] }), [])
  assert.equal(scanPackage(bytes, { indexEntry: entry }).verdict, 'clean')
  assert.deepEqual(entryFor(bytes, 'v1.0.0').icon, entry.icon)
})

test('lists the extensions of a viewers-only package, and no such field for others', () => {
  const contributes = { fileViewers: [{ id: 'sheet', title: 'Sheet', extensions: ['xlsx', 'xls'], entry: 'sheet/index.html' }] }
  const { entry } = build(pkg('1.0.0', { contributes, entry: null }, { 'main.mjs': null, 'sheet/index.html': '<p/>', 'sheet/sheet.js': 'export const a = 1\n' }))
  assert.equal(entry.code, true)
  assert.deepEqual(entry.fileExtensions, ['xls', 'xlsx'])
  assert.equal('fileExtensions' in build(pkg()).entry, false)
})

test('records the systems a manifest names, sorted, and no such field for others', () => {
  const bytes = pkg('1.0.0', { platforms: ['windows', 'macos'] })
  const { entry } = build(bytes)
  assert.deepEqual(entry.platforms, ['macos', 'windows'])
  assert.equal(scanPackage(bytes, { indexEntry: entry }).verdict, 'clean')
  assert.equal('platforms' in build(pkg()).entry, false)
})

test('refuses what the market would not list', () => {
  refusal(() => build(pkg('1.0.0', { name: null })), /manifest\.json has no name: the market shows/)
  refusal(() => build(pkg('1.0.0', { description: '  ' })), /has no description:/)
  refusal(() => build(pkg('1.0.0', { name: 'x'.repeat(65) })), /at most 64/)
  refusal(() => build(pkg('1.0.0', {}, { 'main.mjs': 'eval(x)\n' })), /scan blocked acme\.demo 1\.0\.0/)
  refusal(() => build(pkg('1.0.0', { id: 'antumi.demo' })), /only flyhero\/antumi-plugins may use: pick an id under your own name, like acme\.demo/)
  assert.equal(build(pkg('1.0.0', { id: 'antumi.demo' }), { repository: 'flyhero/antumi-plugins' }).entry.author, 'flyhero')
  refusal(() => build(pkg(), { asset: 'demo.zip' }), /must be named <name>-1\.0\.0\.zip/)
  refusal(() => build(pkg(), { asset: 'demo 1-1.0.0.zip' }), /entry is not valid: asset must be a \.zip file name/)
  // A finding for review does not stop the entry; the maintainer reads it in the pull request.
  const review = build(pkg('1.0.0', {}, { 'main.mjs': 'const r = await fetch("https://api.acme.dev/v")\nconst m = await import(name)\n' }))
  assert.match(review.notes.at(-1), /1 finding\(s\) for a maintainer/)
})

test('picks the only ZIP, or the named one, and refuses to guess', () => {
  const release = (assets, extra) => ({ tag_name: 'v1.0.0', assets: assets.map((name) => ({ name })), ...extra })
  assert.equal(pickAsset(release(['demo-1.0.0.zip', 'checksums.txt'])), 'demo-1.0.0.zip')
  assert.equal(pickAsset(release(['a-1.0.0.zip', 'b-1.0.0.zip']), 'b-1.0.0.zip'), 'b-1.0.0.zip')
  refusal(() => pickAsset(release(['a-1.0.0.zip', 'b-1.0.0.zip'])), /has 2 ZIP assets \(a-1\.0\.0\.zip, b-1\.0\.0\.zip\): name the one/)
  refusal(() => pickAsset(release(['a-1.0.0.zip']), 'c-1.0.0.zip'), /no asset c-1\.0\.0\.zip; its ZIPs are a-1\.0\.0\.zip/)
  refusal(() => pickAsset(release(['notes.txt'])), /no \.zip asset/)
  refusal(() => pickAsset(release(['a-1.0.0.zip'], { prerelease: true })), /pre-release/)
  refusal(() => pickAsset(release(['a-1.0.0.zip'], { draft: true })), /draft/)
})

test('fetches the release by tag, downloads its ZIP and builds the entry', async () => {
  const bytes = pkg('1.2.0')
  const { fetchImpl, calls } = fakeTaggedRelease({ tag: 'demo-v1.2.0', assets: { 'demo-1.2.0.zip': bytes } })
  const built = await buildEntry({ repository: 'acme/plugins', tag: 'demo-v1.2.0', fetchImpl, token: 't0ken', today: '2026-12-18' })
  assert.equal(built.entry.sha256, sha256(bytes))
  assert.equal(built.entry.tagPrefix, 'demo-v')
  assert.match(built.markdown, /^## Scan: acme\.demo 1\.2\.0/)
  // The token goes to the API only, never with the download.
  assert.deepEqual(calls.map((c) => [c.href, c.authorization]), [
    ['https://api.github.com/repos/acme/plugins/releases/tags/demo-v1.2.0', 'Bearer t0ken'],
    ['https://github.com/acme/plugins/releases/download/demo-v1.2.0/demo-1.2.0.zip', undefined]
  ])
  await assert.rejects(buildEntry({ repository: 'acme/plugins', tag: 'v9.9.9', fetchImpl }), /no published release tagged v9\.9\.9/)
  await assert.rejects(buildEntry({ repository: 'acme/plugins; rm -rf /', tag: 'v1', fetchImpl }), /owner\/name/)
  await assert.rejects(buildEntry({ repository: 'acme/plugins', tag: '../v1', fetchImpl }), /release tag/)
  const limited = async () => new Response('{}', { status: 403 })
  await assert.rejects(buildEntry({ repository: 'acme/plugins', tag: 'v1.0.0', fetchImpl: limited }), /rate limited/)
})

test('inserts in id order and replaces only an older version from the same repository', () => {
  const entry = (id, version = '1.0.0', repository = 'acme/plugins') => ({ ...entryFor(pkg(version, { id }), `v${version}`), repository, author: repository.split('/')[0] })
  const index = { version: 1, plugins: [entry('acme.alpha'), entry('acme.gamma')], flagged: [] }
  const added = insertEntry(index, entry('acme.beta'))
  assert.deepEqual(added.index.plugins.map((e) => e.id), ['acme.alpha', 'acme.beta', 'acme.gamma'])
  assert.equal(added.replaced, undefined)
  assert.deepEqual(validateIndex(added.index), [])
  assert.deepEqual(insertEntry(index, entry('aaa.first')).index.plugins[0].id, 'aaa.first')

  const newer = insertEntry(index, entry('acme.gamma', '1.1.0'))
  assert.equal(newer.replaced.version, '1.0.0')
  assert.deepEqual(newer.index.plugins.map((e) => `${e.id}@${e.version}`), ['acme.alpha@1.0.0', 'acme.gamma@1.1.0'])
  refusal(() => insertEntry(index, entry('acme.gamma')), /1\.0\.0 is already listed; submit a newer version/)
  refusal(() => insertEntry(newer.index, entry('acme.gamma', '1.0.5')), /1\.1\.0 is already listed/)
  refusal(() => insertEntry(index, entry('acme.gamma', '2.0.0', 'mallory/plugins')), /already listed from acme\/plugins/)
})

test('orders versions by semver precedence', () => {
  const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.10.0', '2.0.0']
  for (let i = 1; i < ordered.length; i++) {
    assert.ok(compareVersions(ordered[i - 1], ordered[i]) < 0, `${ordered[i - 1]} < ${ordered[i]}`)
    assert.ok(compareVersions(ordered[i], ordered[i - 1]) > 0, `${ordered[i]} > ${ordered[i - 1]}`)
  }
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0)
})

test('records the environment variables a manifest names, sorted, and no such field for others', () => {
  const bytes = pkg('1.0.0', { env: ['HOME', 'ACME_TOKEN'] })
  const { entry } = build(bytes)
  assert.deepEqual(entry.env, ['ACME_TOKEN', 'HOME'])
  const rules = (indexEntry) => scanPackage(bytes, { indexEntry }).findings.filter((f) => f.rule === 'index/mismatch').map((f) => f.key)
  assert.deepEqual(rules(entry), [])
  assert.deepEqual(rules({ ...entry, env: undefined }), ['index/mismatch|manifest.json|env'])
  assert.equal('env' in build(pkg()).entry, false)
})

test('records that a beforeTool is asked about members, and holds the package to it', () => {
  const beforeTool = { label: 'Guard', match: { kinds: ['command'] }, members: true }
  const access = { antumi: [{ scope: 'conversations:content' }, { scope: 'tools:refuse' }], network: ['https://api.acme.dev'], files: [], processes: [] }
  const bytes = pkg('1.0.0', { engines: { antumi: '>=0.27.0' }, contributes: { beforeTool }, access })
  const { entry } = build(bytes)
  assert.equal(entry.members, true)
  assert.deepEqual(scanPackage(bytes, { indexEntry: { ...entry, members: undefined } }).findings.map((f) => f.key), ['index/mismatch|manifest.json|members'])
  assert.equal('members' in build(pkg()).entry, false)
})
