import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readIndex, validateIndex } from './index.mjs'

const entry = (overrides = {}) => ({
  id: 'acme.demo',
  name: 'Demo',
  description: '演示插件',
  descriptionEn: 'A demo plugin',
  author: 'acme',
  repository: 'acme/plugins',
  tag: 'v1.2.0',
  version: '1.2.0',
  asset: 'demo-1.2.0.zip',
  sha256: 'a'.repeat(64),
  code: true,
  contributes: ['sources'],
  access: { antumi: [{ scope: 'tasks:read', why: 'reads tasks' }], network: ['https://api.acme.dev'], files: [], processes: [] },
  scanned: { at: '2026-12-12', rules: 1 },
  ...overrides
})
const index = (plugins = [], flagged = []) => ({ version: 1, plugins, flagged })
const problems = (value) => validateIndex(value).join('\n')

test('the shipped index is valid', async () => {
  assert.deepEqual(validateIndex(await readIndex()), [])
})

test('accepts a well-formed index', () => {
  const official = entry({ id: 'antumi.github', author: 'flyhero', repository: 'flyhero/antumi-plugins', tagPrefix: 'github-v', tag: 'github-v1.2.0', asset: 'antumi-plugin-github-1.2.0.zip' })
  assert.deepEqual(validateIndex(index([entry(), official], [{ id: 'acme.old', versions: ['1.0.0'], reason: '行为异常', reasonEn: 'Misbehaves' }])), [])
  assert.deepEqual(validateIndex(index([entry({ tag: '1.2.0' })])), [])
})

test('rejects what is not the shape', () => {
  assert.match(problems(null), /must be an object/)
  assert.match(problems({ ...index(), version: 2 }), /version must be 1/)
  assert.match(problems({ plugins: [], flagged: [], extra: 1 }), /unknown field extra/)
  assert.match(problems({ version: 1, plugins: {} }), /plugins must be a list/)
  assert.match(problems(index([entry({ surprise: true })])), /unknown field surprise/)
  assert.match(problems(index([{ id: 'acme.demo' }])), /missing name/)
})

test('platforms, when present, is a sorted list of distinct known systems', () => {
  assert.deepEqual(validateIndex(index([entry({ platforms: ['windows'] })])), [])
  assert.deepEqual(validateIndex(index([entry({ platforms: ['linux', 'macos', 'windows'] })])), [])
  for (const platforms of [[], ['win32'], ['windows', 'windows'], ['windows', 'macos'], 'windows', null]) assert.match(problems(index([entry({ platforms })])), /platforms must be distinct systems/, JSON.stringify(platforms))
})

test('env, when present, is a sorted list of distinct variable names', () => {
  assert.deepEqual(validateIndex(index([entry({ env: ['ACME_TOKEN', 'HOME'] })])), [])
  for (const env of [[], ['home'], ['HOME', 'HOME'], ['HOME', 'ACME_TOKEN'], 'HOME', null]) assert.match(problems(index([entry({ env })])), /env must be distinct variable names/, JSON.stringify(env))
})

test('members, when present, is true and goes with beforeTool', () => {
  assert.deepEqual(validateIndex(index([entry({ contributes: ['beforeTool'], members: true })])), [])
  for (const fields of [{ contributes: ['beforeTool'], members: false }, { members: true }]) assert.match(problems(index([entry(fields)])), /members can only be true/, JSON.stringify(fields))
})

test('ids are unique, sorted, and antumi. is reserved', () => {
  assert.match(problems(index([entry(), entry()])), /unique/)
  assert.match(problems(index([entry({ id: 'acme.b' }), entry({ id: 'acme.a' })])), /sorted by id/)
  assert.match(problems(index([entry({ id: 'antumi.fake' })])), /belong to flyhero\/antumi-plugins/)
  assert.match(problems(index([entry({ id: 'Bad_ID' })])), /id must look like/)
  assert.equal(problems(index([entry({ id: 'antumi.real', author: 'flyhero', repository: 'flyhero/antumi-plugins' })])), '')
})

test('author, tag, asset and version agree', () => {
  assert.match(problems(index([entry({ author: 'someone' })])), /repository owner/)
  assert.match(problems(index([entry({ repository: 'not a repo' })])), /owner\/name/)
  assert.match(problems(index([entry({ tag: 'v1.2.1' })])), /tag must be/)
  assert.match(problems(index([entry({ tagPrefix: 'demo-v', tag: 'v1.2.0' })])), /tagPrefix \+ version/)
  assert.equal(problems(index([entry({ tagPrefix: 'demo-v', tag: 'demo-v1.2.0' })])), '')
  assert.match(problems(index([entry({ asset: 'demo-1.2.1.zip' })])), /<name>-<version>\.zip/)
  assert.match(problems(index([entry({ asset: '../demo-1.2.0.zip' })])), /\.zip file name/)
  assert.match(problems(index([entry({ version: '1.2' })])), /semver/)
  assert.match(problems(index([entry({ tag: 'v1.2.0/../x' })])), /valid release tag/)
})

test('an icon is optional and only the manifest\'s path form', () => {
  assert.equal(problems(index([entry({ icon: { path: 'M4 10h12' } })])), '')
  assert.match(problems(index([entry({ icon: { path: '<svg/>' } })])), /icon must be/)
  assert.match(problems(index([entry({ icon: { path: 'M4 10', src: 'https://x.dev/a.png' } })])), /icon must be/)
  assert.equal(problems(index([entry({ icon: { path: 'M12 .297c-6.63 0-12 5.373-12 12', fill: true } })])), '')
  assert.match(problems(index([entry({ icon: { path: 'M4 10', fill: 'yes' } })])), /icon must be/)
})

test('file extensions go with file viewers, sorted and distinct', () => {
  const viewer = (fileExtensions) => problems(index([entry({ contributes: ['fileViewers'], fileExtensions })]))
  assert.equal(viewer(['docx', 'xls', 'xlsx']), '')
  assert.match(viewer(undefined), /goes with contributes fileViewers/)
  assert.match(problems(index([entry({ fileExtensions: ['docx'] })])), /goes with contributes fileViewers/)
  for (const bad of [[], 'docx', ['xlsx', 'docx'], ['docx', 'docx'], ['.docx'], ['DOCX'], null]) assert.match(viewer(bad), /fileExtensions must be/, JSON.stringify(bad))
})

test('a shipped icon file is listed as a checked data URL', () => {
  const data = (type, bytes) => ({ data: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1"/></svg>'
  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13)
  assert.equal(problems(index([entry({ icon: data('image/svg+xml', svg) })])), '')
  assert.equal(problems(index([entry({ icon: data('image/png', png) })])), '')
  assert.match(problems(index([entry({ icon: data('image/gif', png) })])), /icon data must be a data:image\/svg\+xml or data:image\/png base64 URL/)
  assert.match(problems(index([entry({ icon: { data: 'data:image/png,plain' } })])), /icon data must be/)
  assert.match(problems(index([entry({ icon: { data: 'data:image/png;base64,iVBO*w0K' } })])), /icon data must be/)
  assert.match(problems(index([entry({ icon: { data: 'data:image/png;base64,iVBORw0KGgp=' } })])), /canonical base64/)
  assert.match(problems(index([entry({ icon: data('image/png', new Uint8Array([...png, ...new Uint8Array(16 * 1024)])) })])), /at most 16 KiB/)
  // The decoded bytes are held to the scan's checks: a PNG that is not one, or a hostile SVG.
  assert.match(problems(index([entry({ icon: data('image/png', svg) })])), /icon data is not a PNG/)
  assert.match(problems(index([entry({ icon: data('image/svg+xml', png) })])), /icon data is not an SVG/)
  assert.match(problems(index([entry({ icon: data('image/svg+xml', '<svg onload="x()"/>') })])), /icon data has an on… event attribute/)
  assert.match(problems(index([entry({ icon: { ...data('image/svg+xml', svg), path: 'M0 0' } })])), /icon must be \{ data \}/)
  // The manifest's file form never reaches the index: the market cannot read a file from the package.
  assert.match(problems(index([entry({ icon: { file: 'logo.svg' } })])), /icon must be/)
})

test('sha256, scanned, contributes and access are strict', () => {
  assert.match(problems(index([entry({ sha256: 'A'.repeat(64) })])), /sha256/)
  assert.match(problems(index([entry({ sha256: 'a'.repeat(63) })])), /sha256/)
  assert.match(problems(index([entry({ scanned: { at: '2026-02-30', rules: 1 } })])), /scanned\.at/)
  assert.match(problems(index([entry({ scanned: { at: '2026-12-12', rules: 0 } })])), /scanned\.rules/)
  assert.match(problems(index([entry({ contributes: ['sources', 'pets'] })])), /sorted/)
  assert.match(problems(index([entry({ contributes: ['widgets'] })])), /kinds from/)
  assert.match(problems(index([entry({ code: 'yes' })])), /code must be/)
  assert.match(problems(index([entry({ access: { antumi: [{ scope: 'root' }], network: [], files: [], processes: [] } })])), /access\.antumi/)
  assert.match(problems(index([entry({ access: { antumi: [], network: ['http://a.dev'], files: [], processes: [] } })])), /https origins/)
  assert.match(problems(index([entry({ access: { antumi: [], network: [], files: [{ path: '/x', mode: 'exec' }], processes: [] } })])), /access\.files/)
  assert.match(problems(index([entry({ code: false, access: { antumi: [], network: [], files: [], processes: ['git'] } })])), /without code/)
  assert.match(problems(index([entry({ access: { antumi: [], network: [], files: [], processes: [], extra: [] } })])), /unknown field extra/)
})

test('flagged versions are validated and sorted', () => {
  const flag = (overrides) => ({ id: 'acme.demo', versions: ['1.0.0'], reason: 'r', reasonEn: 'r', ...overrides })
  assert.match(problems(index([], [flag({ versions: [] })])), /versions/)
  assert.match(problems(index([], [flag({ versions: ['x'] })])), /versions/)
  assert.match(problems(index([], [flag({ reason: '' })])), /reason/)
  assert.match(problems(index([], [flag(), flag()])), /unique/)
  assert.match(problems(index([], [flag({ id: 'acme.b' }), flag({ id: 'acme.a' })])), /sorted/)
})

test('networkFromSettings may only be true', () => {
  const access = (extra) => ({ antumi: [], network: [], files: [], processes: [], ...extra })
  assert.equal(problems(index([entry({ access: access({ networkFromSettings: true }) })])), '')
  assert.match(problems(index([entry({ access: access({ networkFromSettings: false }) })])), /networkFromSettings/)
})
