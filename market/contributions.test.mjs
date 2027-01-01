import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { readManifest } from './manifest-contract.mjs'
import { promptPatternProblem } from './prompt-pattern.mjs'
import { paletteFileProblem, paletteValueProblem, themeFileProblem } from './style-files.mjs'
import { scanPackage } from './scan.mjs'
import { packageOf } from './fixture-packages.mjs'

const rulesOf = (report) => report.findings.map((f) => f.rule)
const grants = (...scopes) => ({ access: { antumi: scopes.map((scope) => ({ scope })), network: [], files: [], processes: [] } })
const read = (contributes) => readManifest(new TextEncoder().encode(JSON.stringify({ id: 'acme.demo', version: '1.0.0', engines: { antumi: '>=0.24.0' }, entry: { runtime: 'node', main: 'main.mjs' }, contributes })))
const refused = (contributes, pattern) => assert.match(read(contributes).errors?.join(';') ?? '', pattern)
const palette = (extra = {}) => JSON.stringify({ format: 'antumi-palette', version: 1, id: 'sea', name: 'Sea', light: { '--text': '#111111' }, dark: { '--text': '#eeeeee' }, ...extra })
const theme = (extra = {}) => JSON.stringify({ format: 'antumi-markdown-theme', version: 1, name: 'Calm', css: '.markdown { color: red }', ...extra })

test('the contract reads views, mentions, promptContext, themes and palettes', () => {
  const full = read({
    views: [{ id: 'board', slot: 'panel', title: 'Board', render: 'declarative' }, { id: 'home', slot: 'overview', title: 'Home', render: 'frame', entry: 'ui/index.html', translations: { en: { title: 'Home' } } }],
    mentions: [{ id: 'docs', label: 'Docs' }],
    promptContext: { label: 'Tickets', match: { keywords: ['ticket'], pattern: '#\\d+' } },
    markdownThemes: [{ path: 'themes/calm.json' }], palettes: [{ path: 'palettes/sea.json' }]
  })
  assert.ok(full.manifest, JSON.stringify(full.errors))
  assert.deepEqual(Object.keys(full.manifest.contributes).sort(), ['markdownThemes', 'mentions', 'palettes', 'promptContext', 'views'])
})

test('the contract refuses what the app refuses in those declarations', () => {
  const view = { id: 'board', slot: 'panel', title: 'Board', render: 'declarative' }
  refused({ views: [{ ...view, entry: 'ui/index.html' }] }, /entry exactly when/)
  refused({ views: [{ ...view, render: 'frame' }] }, /entry exactly when/)
  refused({ views: [{ ...view, slot: 'sidebar' }] }, /slot/)
  refused({ views: [view, view] }, /same id twice/)
  refused({ views: Array.from({ length: 9 }, (_, i) => ({ ...view, id: `v${i}` })) }, /up to 8/)
  refused({ pages: [{ id: 'board', entry: 'ui/index.html' }], views: [view] }, /id of a page/)
  refused({ mentions: [{ id: 'docs', label: '' }] }, /id and a label/)
  refused({ mentions: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, label: id })) }, /up to 4/)
  refused({ markdownThemes: [{ path: 'theme.css' }] }, /\.json/)
  refused({ palettes: [{ path: 'a.json' }, { path: 'a.json' }] }, /same path twice/)
  refused({ palettes: Array.from({ length: 9 }, (_, i) => ({ path: `${i}.json` })) }, /up to 8/)
  refused({ promptContext: { label: 'T', match: {} } }, /keywords or a pattern/)
  refused({ promptContext: { label: 'T', match: { keywords: ['a'] } } }, /keywords/)
  refused({ promptContext: { label: 'T', match: { pattern: '(a+)+$' } } }, /refused: .*plain text/)
  refused({ promptContext: [{ label: 'T', match: { keywords: ['ticket'] } }] }, /label and a match/)
})

test('a promptContext needs both of its scopes', () => {
  const declared = { promptContext: { label: 'Tickets', match: { keywords: ['ticket'] } } }
  const scan = (access) => scanPackage(packageOf({}, { contributes: declared, ...access }))
  assert.deepEqual(rulesOf(scan(grants('conversations:content', 'conversations:send'))), [])
  for (const have of [['conversations:content'], ['conversations:send'], []]) {
    const report = scan(grants(...have))
    assert.deepEqual([...new Set(rulesOf(report))], ['prompt/scope-missing'], have.join())
    assert.equal(report.findings.length, 2 - have.length)
    assert.equal(report.verdict, 'blocked')
  }
  assert.equal(scan({ access: null }).findings.filter((f) => f.rule === 'prompt/scope-missing').length, 2)
})

test('the contract reads a memory store as the app does', () => {
  for (const memory of [{ label: 'Mem0' }, { label: 'x'.repeat(64), remember: false }, { label: 'Mem0', remember: true, translations: { 'pt-BR': { label: 'Mem0' }, ja: {} } }]) {
    assert.deepEqual(read({ memory }).manifest?.contributes, { memory }, JSON.stringify(memory))
  }
  for (const memory of [{}, { label: '' }, { label: 'x'.repeat(65) }, [{ label: 'Mem0' }], 'Mem0']) refused({ memory }, /memory needs a label/)
  for (const translations of [[], { pt_BR: {} }, { en: 'Mem0' }, { en: { label: '' } }, Object.fromEntries('aa ab af ak am an ar as av ay az ba be bg bm bn bo'.split(' ').map((tag) => [tag, {}]))]) {
    refused({ memory: { label: 'Mem0', translations } }, /translations/)
  }
  refused({ memory: { label: 'Mem0', remember: 'yes' } }, /remember/)
})

test('a memory store needs both of its scopes and an entry', () => {
  const engines = { antumi: '>=0.23.4-beta.4' }
  const declared = { memory: { label: 'Mem0', remember: true } }
  const scan = (access) => scanPackage(packageOf({}, { engines, contributes: declared, ...access }))
  assert.deepEqual(rulesOf(scan(grants('conversations:content', 'conversations:send'))), [])
  for (const have of [['conversations:content'], ['conversations:send'], []]) {
    const report = scan(grants(...have))
    assert.deepEqual([...new Set(rulesOf(report))], ['memory/scope-missing'], have.join())
    assert.equal(report.findings.length, 2 - have.length)
    assert.equal(report.verdict, 'blocked')
  }
  assert.equal(scan({ access: null }).findings.filter((f) => f.rule === 'memory/scope-missing').length, 2)
  assert.throws(() => scanPackage(packageOf({}, { engines, contributes: declared, entry: null, ...grants('conversations:content', 'conversations:send') })), /requires a node entry/)
})

test('a mention source without any access is blocked as a backend', () => {
  assert.deepEqual(rulesOf(scanPackage(packageOf({}, { contributes: { mentions: [{ id: 'docs', label: 'Docs' }] }, access: null }))), ['access/backend-without-access'])
})

test('a palette or theme the app would refuse is blocked, one it takes is clean', () => {
  const scan = (files, contributes = { palettes: [{ path: 'p.json' }], markdownThemes: [{ path: 't.json' }] }) => scanPackage(packageOf(files, { contributes, entry: null }))
  assert.deepEqual(rulesOf(scan({ 'p.json': palette(), 't.json': theme() })), [])
  const badPalette = scan({ 'p.json': palette({ light: { '--text': 'url(https://evil.example/x.png)' } }), 't.json': theme() })
  assert.deepEqual(rulesOf(badPalette), ['styles/palette-invalid'])
  assert.match(badPalette.findings[0].excerpt, /not a plain colour/)
  assert.equal(badPalette.verdict, 'blocked')
  assert.deepEqual(rulesOf(scan({ 'p.json': palette(), 't.json': theme({ format: 'other' }) })), ['styles/theme-invalid'])
  assert.deepEqual(rulesOf(scan({ 'p.json': '{ not json', 't.json': theme() })), ['styles/palette-invalid'])
  assert.deepEqual(rulesOf(scan({ 'p.json': palette({ name: 'x'.repeat(20 * 1024) }), 't.json': theme() })), ['styles/palette-invalid'])
  assert.deepEqual(rulesOf(scan({ 'p.json': palette(), 't.json': theme({ css: 'a'.repeat(70 * 1024) }) })), ['styles/theme-invalid'])
  // A file the manifest names but the package lacks is the existing path rule's.
  assert.deepEqual(rulesOf(scan({ 'p.json': palette() })), ['package/contributed-path-missing'])
})

test('palette and theme shapes match the app (the cases of plugin-styles.test.ts)', () => {
  const file = JSON.parse(palette())
  assert.equal(paletteFileProblem(file), null)
  for (const bad of [{ light: { color: '#fff' } }, { light: { '--a;b': '#fff' } }, { id: 'Not Valid' }, { version: 2 }, { light: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`--t${i}`, '#fff'])) }, { name: '  ' }, { dark: undefined }]) assert.notEqual(paletteFileProblem({ ...file, ...bad }), null, JSON.stringify(bad).slice(0, 60))
  assert.equal(themeFileProblem({ format: 'antumi-markdown-theme', version: 1, name: 'x' }), null)
  assert.notEqual(themeFileProblem({ format: 'antumi-markdown-theme', version: 1, name: '' }), null)
})

test('a frame view entry is scanned as a page entry is', () => {
  const frame = (entry, files = {}, extra = {}) => scanPackage(packageOf({ [entry]: '<p>hi</p>', ...files }, { contributes: { views: [{ id: 'home', slot: 'overview', title: 'Home', render: 'frame', entry }] }, ...extra }))
  assert.deepEqual(rulesOf(frame('ui/index.html')), [])
  assert.deepEqual(rulesOf(frame('ui/index.html', { 'ui/index.html': '<script>run()</script>' })), ['package/markup-script'])
  assert.deepEqual(rulesOf(frame('ui/index.html', { 'ui/app.js': 'eval("1")' })), ['dynamic/eval'])
  assert.deepEqual(rulesOf(frame('ui/index.html', { 'ui/index.html': null })), ['package/contributed-path-missing'])
  assert.deepEqual(rulesOf(frame('index.html')), ['package/page-directory'])
  assert.deepEqual(rulesOf(frame('ui/index.htm')), ['package/page-directory'])
  assert.deepEqual(rulesOf(frame('ui/index.html', { 'ui/main.mjs': 'export const a = 1' }, { entry: { runtime: 'node', main: 'ui/main.mjs' } })), ['package/page-directory'])
  const page = scanPackage(packageOf({ 'ui/index.html': '<p/>', 'ui/main.mjs': 'export const a = 1' }, { contributes: { pages: [{ id: 'p', label: 'P', entry: 'ui/index.html' }] }, entry: { runtime: 'node', main: 'ui/main.mjs' } }))
  assert.deepEqual(rulesOf(page), ['package/page-directory'])
})

const tool = (extra = {}) => ({ name: 'find_ticket', title: 'Find a ticket', description: 'Looks a ticket up by its number.', inputSchema: { type: 'object', properties: { id: { type: 'string' } } }, ...extra })
const hook = (match = { kinds: ['command'], keywords: ['git push'] }) => ({ label: 'Force pushes', match })

test('the contract reads tools, beforeTool, buttons and command icons', () => {
  const full = read({
    tools: [tool(), tool({ name: 'list_tickets', readOnly: true })], beforeTool: hook(),
    commands: [{ id: 'go', title: 'Go', icon: { path: 'M4 10h12' } }], menus: { titlebar: ['go'], composer: ['go'], composerHeader: ['go'], composerActions: ['go'] }
  })
  assert.ok(full.manifest, JSON.stringify(full.errors))
  assert.deepEqual(Object.keys(full.manifest.contributes).sort(), ['beforeTool', 'commands', 'menus', 'tools'])
  assert.ok(read({ beforeTool: hook({ kinds: ['command', 'edit', 'other'] }) }).manifest, 'without keywords it is asked about all of its kinds')
})

test('the contract refuses what the app refuses in tools, beforeTool and command icons', () => {
  refused({ tools: [tool({ name: 'find-ticket' })] }, /needs a name/)
  refused({ tools: [tool(), tool()] }, /same name twice/)
  refused({ tools: Array.from({ length: 17 }, (_, i) => tool({ name: `t${i}` })) }, /up to 16/)
  refused({ tools: [tool({ title: '' })] }, /title/)
  refused({ tools: [tool({ description: 'x'.repeat(1001) })] }, /description/)
  refused({ tools: [tool({ readOnly: false })] }, /readOnly/)
  refused({ tools: [tool({ inputSchema: { type: 'string' } })] }, /type object/)
  refused({ tools: [tool({ inputSchema: { type: 'object', anyOf: [] } })] }, /top level/)
  refused({ tools: [tool({ inputSchema: { type: 'object', properties: { 'a b': {} } } })] }, /names its properties/)
  refused({ tools: [tool({ inputSchema: { type: 'object', description: 'x'.repeat(9000) } })] }, /8 KiB/)
  let deep = {}
  for (let i = 0; i < 40; i++) deep = { deep }
  refused({ tools: [tool({ inputSchema: { type: 'object', deep } })] }, /32 deep/)
  refused({ beforeTool: [hook()] }, /label and a match/)
  refused({ beforeTool: hook({ keywords: ['git push'] }) }, /kinds/)
  refused({ beforeTool: hook({ kinds: ['command', 'command'] }) }, /kinds/)
  refused({ beforeTool: hook({ kinds: ['read'] }) }, /kinds/)
  refused({ beforeTool: hook({ kinds: ['command'], keywords: ['a'] }) }, /keywords/)
  refused({ beforeTool: hook({ kinds: ['command'], pattern: '(a+)+$' }) }, /refused: .*plain text/)
  refused({ commands: [{ id: 'go', title: 'Go', icon: { path: '<svg/>' } }] }, /icon must be/)
  refused({ commands: [{ id: 'go', title: 'Go' }], menus: { statusbar: ['go'] } }, /composerHeader or composerActions/)
  refused({ commands: [{ id: 'go', title: 'Go' }], menus: { composerActions: ['other'] } }, /undeclared command other/)
})

test('a beforeTool needs both of its scopes, and tools an access list', () => {
  const scan = (access) => scanPackage(packageOf({}, { contributes: { beforeTool: hook() }, ...access }))
  assert.deepEqual(rulesOf(scan(grants('conversations:content', 'tools:refuse'))), [])
  for (const have of [['conversations:content'], ['tools:refuse'], []]) {
    const report = scan(grants(...have))
    assert.deepEqual([...new Set(rulesOf(report))], ['hook/scope-missing'], have.join())
    assert.equal(report.findings.length, 2 - have.length)
    assert.equal(report.verdict, 'blocked')
  }
  assert.deepEqual(rulesOf(scanPackage(packageOf({}, { contributes: { tools: [tool()] }, ...grants() }))), [])
  assert.deepEqual(rulesOf(scanPackage(packageOf({}, { contributes: { tools: [tool()] }, access: null }))), ['access/backend-without-access'])
})

test('a command that rewrites the draft needs composer:draft, and gaining it widens the access', () => {
  const polish = (extra = {}) => ({ commands: [{ id: 'polish', title: 'Polish', draft: true, ...extra }], menus: { composerActions: ['polish'] } })
  assert.equal(read(polish()).manifest.contributes.commands[0].draft, true)
  for (const draft of [false, 'yes', {}]) refused(polish({ draft }), /draft can only be true/)
  const pack = (version, contributes, ...scopes) => packageOf({}, { version, contributes, ...grants(...scopes) })
  assert.deepEqual(rulesOf(scanPackage(pack('1.0.0', polish(), 'composer:draft'))), [])
  const without = scanPackage(pack('1.0.0', polish()))
  assert.deepEqual(rulesOf(without), ['draft/scope-missing'])
  assert.equal(without.verdict, 'blocked')
  const wider = scanPackage(pack('1.1.0', polish(), 'composer:draft'), { previous: pack('1.0.0', { commands: [{ id: 'polish', title: 'Polish' }] }) })
  assert.equal(wider.accessWidened, true)
  assert.deepEqual(wider.previous.accessAdded.antumi, ['composer:draft'])
})

test('a release that starts refusing what agents do has widened its access', () => {
  const version = (number, contributes, ...scopes) => packageOf({}, { version: number, contributes, ...grants(...scopes) })
  const commands = [{ id: 'go', title: 'Go' }]
  const report = scanPackage(version('1.1.0', { commands, beforeTool: hook() }, 'conversations:content', 'tools:refuse'), { previous: version('1.0.0', { commands }, 'conversations:content') })
  assert.equal(report.accessWidened, true)
  assert.deepEqual(report.previous.accessAdded.antumi, ['tools:refuse'])
})

test('the contract reads quotas, refuses what the app refuses, and asks for an access list', () => {
  const quota = (extra = {}) => ({ id: 'plan', title: 'Plan', translations: { en: { title: 'Plan' } }, icon: { path: 'M4 13h8' }, ...extra })
  assert.deepEqual(Object.keys(read({ quotas: [quota(), quota({ id: 'extra' })] }).manifest.contributes), ['quotas'])
  refused({ quotas: [quota({ id: 'Plan' })] }, /needs an id and a title/)
  refused({ quotas: [quota({ title: '' })] }, /needs an id and a title/)
  refused({ quotas: [quota({ icon: { file: 'icon.svg' } })] }, /icon/)
  refused({ quotas: [quota(), quota()] }, /same id twice/)
  refused({ quotas: Array.from({ length: 5 }, (_, i) => quota({ id: `q${i}` })) }, /up to 4/)
  assert.deepEqual(rulesOf(scanPackage(packageOf({}, { contributes: { quotas: [quota()] }, ...grants() }))), [])
  assert.deepEqual(rulesOf(scanPackage(packageOf({}, { contributes: { quotas: [quota()] }, access: null }))), ['access/backend-without-access'])
})

const daily = { id: 'daily', target: { quota: 'points' }, timeZone: 'Asia/Shanghai' }
const points = { id: 'points', title: 'Points' }
const dailyPlan = { checkins: [daily], quotas: [points] }

test('daily check-ins appear in the index and run under the backend access rules', () => {
  const manifest = { contributes: dailyPlan, engines: { antumi: '>=0.23.4-beta.3 <1.0.0' } }
  const report = scanPackage(packageOf({}, { ...manifest, ...grants() }))
  assert.equal(report.verdict, 'clean')
  assert.deepEqual(report.indexEntry.contributes, ['checkins', 'quotas'])
  assert.deepEqual(rulesOf(scanPackage(packageOf({}, { ...manifest, access: null }))), ['access/backend-without-access'])
  assert.throws(() => scanPackage(packageOf({}, { ...manifest, entry: null })), /entry/)
})

test('each check-in needs a unique id, one local quota and an IANA time zone', () => {
  assert.deepEqual(read(dailyPlan).manifest.contributes, dailyPlan)
  refused({ checkins: [daily] }, /undeclared quota/)
  refused({ ...dailyPlan, checkins: [daily, { ...daily, id: 'extra' }] }, /same quota twice/)
  refused({ quotas: [points, { id: 'extra', title: 'Extra' }], checkins: [daily, { ...daily, target: { quota: 'extra' } }] }, /same id twice/)
  refused({ ...dailyPlan, checkins: Array(5).fill(daily) }, /up to 4/)
  for (const change of [{ id: 'Bad' }, { timeZone: 'Mars/Base' }, { timeZone: '+08:00' }, { timeZone: null }, { target: { agent: 'other' } }, { target: { quota: 'points', extra: true } }, { mode: 'automatic' }]) {
    refused({ ...dailyPlan, checkins: [{ ...daily, ...change }] }, /checkins/)
  }
  refused({ ...dailyPlan, checkins: [null] }, /must be an object/)
  refused({ ...dailyPlan, quotas: [null] }, /must be an object/)
})

test('all engine alternatives exclude hosts that silently discard check-ins', () => {
  const readRange = (antumi) => readManifest(Buffer.from(JSON.stringify({ id: 'acme.demo', version: '1.0.0', engines: { antumi }, entry: { runtime: 'node', main: 'main.mjs' }, contributes: dailyPlan })))
  for (const range of ['>=0.23.4-beta.3', '>=0.23.4-beta.10', '<1.0.0 >=0.24.0', '>=0.23.4 || >=1.0.0']) assert.ok(readRange(range).manifest, range)
  for (const range of [null, '*', '>=0.23.4-beta.2', '>=0.23.4-alpha.10', '^0.23.4', '~0.23.4', '>=0.24.0 || *', '>=0.24.0 || >=0.10.0', '>=0.24.0 garbage']) {
    assert.match(readRange(range).errors.join(' '), /engines.antumi/)
  }
})

test('a memory store or a setting tied to another needs the floor that keeps out hosts which drop it', () => {
  const readRange = (antumi, contributes) => readManifest(Buffer.from(JSON.stringify({ id: 'acme.demo', version: '1.0.0', engines: { antumi }, entry: { runtime: 'node', main: 'main.mjs' }, contributes })))
  const server = { key: 'server', type: 'url', label: 'Server', required: false }
  const token = { key: 'token', type: 'secret', label: 'Token', required: true, requiredUnless: 'server' }
  const go = { commands: [{ id: 'go', title: 'Go' }] }
  for (const [name, contributes] of [['memory store', { memory: { label: 'Mem0' } }], ['bindsCredential', { ...go, settings: [{ ...server, bindsCredential: true }] }], ['requiredUnless', { ...go, settings: [server, token] }]]) {
    for (const range of ['>=0.23.4-beta.4', '>=0.23.4-beta.4 <1.0.0', '>=0.23.4 || >=1.0.0']) assert.ok(readRange(range, contributes).manifest, `${name} ${range}`)
    for (const range of [null, '*', '>=0.23.4-beta.3', '^0.23.4', '>=0.24.0 || >=0.23.4-beta.3']) assert.match(readRange(range, contributes).errors.join(' '), new RegExp(`>=0\\.23\\.4-beta\\.4 or later in every range for .*${name}`))
  }
  assert.ok(readRange('*', { ...go, settings: [server] }).manifest)
})

test('a folder setting is a text without a default, and needs the floor that keeps out hosts which drop it', () => {
  const read = (antumi, setting) => readManifest(Buffer.from(JSON.stringify({ id: 'acme.demo', version: '1.0.0', engines: { antumi }, entry: { runtime: 'node', main: 'main.mjs' }, contributes: { commands: [{ id: 'go', title: 'Go' }], settings: [setting] } })))
  const library = { key: 'library', type: 'text', label: 'Library', required: true, folder: true }
  assert.ok(read('>=0.26.0 <1.0.0', library).manifest)
  assert.match(read('>=0.24.0 <1.0.0', library).errors.join(' '), />=0\.26\.0 or later in every range for .*folder/)
  assert.match(read('>=0.26.0', { ...library, folder: 'yes' }).errors.join(' '), /folder must be true or false/)
  assert.match(read('>=0.26.0', { ...library, default: '/tmp' }).errors.join(' '), /folder needs type text/)
  assert.match(read('>=0.26.0', { ...library, type: 'url' }).errors.join(' '), /folder needs type text/)
})

const word = (extra = {}) => ({ id: 'word', title: 'Word', translations: { en: { title: 'Word' } }, extensions: ['docx'], entry: 'word/index.html', ...extra })
const viewers = { 'word/index.html': '<p>hi</p>', 'word/word.js': 'export const url = "http://schemas.acme.dev/x"\nawait fetch("https://api.acme.dev/up")\n' }
const viewerPackage = (files = {}, manifest = {}) => packageOf({ ...viewers, ...files }, { contributes: { fileViewers: [word()] }, entry: null, ...grants(), ...manifest })

test('the contract reads file viewers and refuses what the app refuses', () => {
  assert.deepEqual(Object.keys(read({ fileViewers: [word(), word({ id: 'sheet', extensions: ['xlsx', 'c++', 'x_1-a'] })] }).manifest.contributes), ['fileViewers'])
  for (const id of ['Word', '', 7]) refused({ fileViewers: [word({ id })] }, /needs an id and a title/)
  for (const title of ['', 'x'.repeat(65), undefined]) refused({ fileViewers: [word({ title })] }, /needs an id and a title/)
  for (const extensions of [undefined, [], ['.docx'], ['DOCX'], ['docx', 'docx'], ['a'.repeat(17)], [1], Array.from({ length: 33 }, (_, i) => `x${i}`)]) refused({ fileViewers: [word({ extensions })] }, /extensions must be 1 to 32/)
  refused({ fileViewers: [word({ entry: undefined })] }, /entry is required/)
  refused({ fileViewers: [word(), word()] }, /same id twice/)
  refused({ fileViewers: [null] }, /must be an object/)
  refused({ fileViewers: Array.from({ length: 9 }, (_, i) => word({ id: `v${i}` })) }, /up to 8/)
  refused({ fileViewers: [word()], pages: [{ id: 'word', entry: 'ui/index.html' }] }, /id of a page or view/)
  refused({ fileViewers: [word()], views: [{ id: 'word', slot: 'panel', title: 'W', render: 'declarative' }] }, /id of a page or view/)
})

test('viewers alone need no backend, count as code and list their extensions', () => {
  const sheet = word({ id: 'sheet', extensions: ['xlsx', 'docx', 'xls'], entry: 'sheet/index.html' })
  const report = scanPackage(viewerPackage({ 'sheet/index.html': '<p/>' }, { contributes: { fileViewers: [word(), sheet] } }))
  assert.equal(report.verdict, 'clean', JSON.stringify(report.findings))
  assert.equal(report.indexEntry.code, true)
  assert.deepEqual(report.indexEntry.contributes, ['fileViewers'])
  assert.deepEqual(report.indexEntry.fileExtensions, ['docx', 'xls', 'xlsx'])
  assert.equal(scanPackage(packageOf()).indexEntry.fileExtensions, undefined)
  // JavaScript outside the viewers' directories still belongs to nothing the manifest declares.
  assert.deepEqual(rulesOf(scanPackage(viewerPackage({ 'other/a.js': 'export const a = 1' }))), ['package/undeclared-code'])
  assert.deepEqual(rulesOf(scanPackage(viewerPackage({ 'word/skill/SKILL.md': '# x', 'word/skill/a.js': 'export const a = 1' }, { contributes: { fileViewers: [word()], skills: [{ path: 'word/skill' }] } }))), ['package/undeclared-code'])
  assert.deepEqual(rulesOf(scanPackage(viewerPackage({}, { access: null }))), ['access/backend-without-access'])
})

test('the systems a plugin is limited to are known names, and the index must agree', () => {
  const read = (platforms) => readManifest(Buffer.from(JSON.stringify({ id: 'acme.demo', version: '1.0.0', engines: { antumi: '*' }, contributes: { skills: [{ path: 'skills/a' }] }, platforms })))
  assert.deepEqual(read(['windows', 'linux']).manifest.platforms, ['linux', 'windows'])
  assert.equal(read(undefined).manifest.platforms, undefined)
  for (const platforms of [[], ['win32'], ['windows', 'windows'], 'windows', null]) assert.match((read(platforms).errors ?? []).join('\n'), /platforms must be a list/, JSON.stringify(platforms))

  const mismatched = (manifest, platforms) => scanPackage(viewerPackage({}, manifest), { indexEntry: { id: 'acme.demo', version: '1.0.0', code: true, contributes: ['fileViewers'], fileExtensions: ['docx'], platforms } }).findings.map((f) => f.key)
  assert.deepEqual(mismatched({ platforms: ['windows'] }, ['windows']), [])
  assert.deepEqual(mismatched({ platforms: ['windows'] }, undefined), ['index/mismatch|manifest.json|platforms'])
  assert.deepEqual(mismatched({}, ['windows']), ['index/mismatch|manifest.json|platforms'])
})

test('a viewer entry is held to the rules of a page entry', () => {
  assert.deepEqual(rulesOf(scanPackage(viewerPackage({ 'word/index.html': null }))), ['package/contributed-path-missing'])
  assert.deepEqual(rulesOf(scanPackage(viewerPackage({ 'word/index.html': '<script src="word.js"></script>' }))), ['package/markup-script'])
  assert.deepEqual(rulesOf(scanPackage(packageOf({ 'index.html': '<p/>' }, { contributes: { fileViewers: [word({ entry: 'index.html' })] }, entry: null, ...grants() }))), ['package/page-directory'])
  assert.deepEqual(rulesOf(scanPackage(viewerPackage({ 'word/main.mjs': 'export const a = 1' }, { entry: { runtime: 'node', main: 'word/main.mjs' } }))), ['package/page-directory'])
})

test('only host findings are left out, and only for what runs in a viewer alone', () => {
  const hosts = ['network/plain-http', 'network/undeclared-host']
  const scan = (files, manifest) => [...new Set(rulesOf(scanPackage(viewerPackage(files, manifest))))]
  const entry = { runtime: 'node', main: 'main.mjs' }
  assert.deepEqual(scan(), [])
  assert.deepEqual(scan({}, { entry }), [])
  assert.deepEqual(scan({ 'word/word.js': 'eval("1")\nimport "net"\nconst k = process.env.KEY\n' }), ['dynamic/eval', 'env/undeclared', 'network/raw-socket'])
  // The same file in a page's directory, run as an MCP server, or loaded by the backend can reach the network.
  assert.deepEqual(scan({}, { entry, contributes: { fileViewers: [word()], pages: [{ id: 'p', label: 'P', entry: 'word/index.html' }] } }), hosts)
  assert.deepEqual(scan({}, { contributes: { fileViewers: [word()], mcpServers: [{ name: 'm', main: 'word/word.js' }] } }), hosts)
  assert.deepEqual(scan({ 'main.mjs': 'import "./x/../word/word.js"\n' }, { entry }), hosts)
  assert.deepEqual(scan({ 'main.mjs': 'const f = await fetch("https://api.acme.dev/up")\n' }, { entry }), ['network/undeclared-host'])
})

test('gaining a viewer widens a package that had no code, and the index must list its extensions', () => {
  const older = (manifest) => packageOf({ 'p.json': palette() }, { ...grants(), ...manifest })
  const report = scanPackage(viewerPackage({}, { version: '1.1.0' }), { previous: older({ contributes: { palettes: [{ path: 'p.json' }] }, entry: null }) })
  assert.equal(report.accessWidened, true)
  assert.equal(scanPackage(viewerPackage({}, { version: '1.1.0' }), { previous: older({}) }).accessWidened, false)
  const mismatched = (fileExtensions) => scanPackage(viewerPackage(), { indexEntry: { id: 'acme.demo', version: '1.0.0', code: true, contributes: ['fileViewers'], fileExtensions } }).findings.map((f) => f.key)
  assert.deepEqual(mismatched(['docx']), [])
  assert.deepEqual(mismatched(undefined), ['index/mismatch|manifest.json|fileExtensions'])
})

// The tables of the app's own tests, read from the main repository so the two cannot drift silently.
// Without ANTUMI_REPO the copies below still run.
const repository = process.env.ANTUMI_REPO
const appTest = (file) => {
  const target = path.join(repository, 'packages/protocol/src', file)
  assert.ok(existsSync(target), 'ANTUMI_REPO is not the main repository')
  return readFileSync(target, 'utf8')
}
// The array literal that starts at or after `marker`, evaluated: the tables are plain data (a few use .repeat or .replace).
const tableAfter = (source, marker, from = 0) => {
  const start = source.indexOf(marker, from)
  assert.ok(start >= 0, `the app's test no longer has ${marker}: update this test`)
  const open = source.indexOf('[', start + marker.length - 1)
  let depth = 0
  let quote = ''
  for (let at = open; at < source.length; at++) {
    const ch = source[at]
    if (quote) { if (ch === '\\') at++; else if (ch === quote) quote = '' } else if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '[') depth++
    else if (ch === ']' && --depth === 0) return { table: new Function(`return ${source.slice(open, at + 1)}`)(), end: at }
  }
  throw new Error(`no end of the table after ${marker}`)
}

const ACCEPTED_VALUES = ['#fff', '#ffff', '#c2542d', '#c2542d55', '#C2542D', 'rgb(194 84 45)', 'rgb(194, 84, 45)', 'rgba(0, 0, 0, 0.4)', 'rgb(0 0 0 / 4%)', 'rgb(none 0 0)', 'hsl(12 62% 46%)', 'oklch(62% 0.15 40)', 'color-mix(in oklab, #c2542d 60%, #000000)', 'color-mix(in oklab, color-mix(in srgb, #fff, #000) 50%, #123)']
const REFUSED_VALUES = ['url(https://evil.example/x.png)', 'rgb(0 0 0); background: red', 'var(--text)', '#ggg', 'red', 'rgb(0 0 calc(1 + 2))', 'rgb(0 0 0', 'color-mix(in oklab, #fff 150%, #000)', 'light-dark(#fff, #000)', '', `#${'a'.repeat(80)}`, 'rgb(0 0 0) !important', '\\75rl(x)']

test('palette values: a copy of the app table', () => {
  for (const value of ACCEPTED_VALUES) assert.equal(paletteValueProblem(value), null, value)
  for (const value of REFUSED_VALUES) assert.notEqual(paletteValueProblem(value), null, value)
})

test('palette values match the app test table in the main repository', { skip: repository ? false : 'set ANTUMI_REPO to the main repository to compare' }, () => {
  const source = appTest('plugin-styles.test.ts')
  const accepted = tableAfter(source, 'it.each([')
  const refusedAll = tableAfter(source, 'it.each([', accepted.end)
  assert.ok(accepted.table.length >= 10 && refusedAll.table.length >= 10, 'the tables were not read')
  for (const value of accepted.table) assert.equal(paletteValueProblem(value), null, `the app accepts ${JSON.stringify(value)}`)
  for (const [value, why] of refusedAll.table) assert.notEqual(paletteValueProblem(value), null, `the app refuses ${JSON.stringify(value)} (${why})`)
})

test('prompt patterns: a copy of the app table', () => {
  for (const pattern of ['\\b[A-Z]{2,10}-\\d+\\b', '#\\d+', '(?:issue|ticket) \\d{1,6}', '[^\\s]+@example\\.com', 'JIRA|LINEAR-\\d+', 'x*y']) assert.equal(promptPatternProblem(pattern), null, pattern)
  for (const [pattern, named] of [['(a+)+$', 'plain text, not +'], ['(a)\\1', 'backreferences'], ['foo(?=bar)', 'lookahead'], ['a**', 'cannot follow another quantifier'], ['a*', 'every message would match'], ['', 'empty'], ['[z-a]', 'out of order'], ['\\d{100}\\d{100}\\d{100}', 'too large']]) assert.match(promptPatternProblem(pattern) ?? '', new RegExp(named), pattern)
})

test('prompt patterns match the app test table in the main repository', { skip: repository ? false : 'set ANTUMI_REPO to the main repository to compare' }, () => {
  const source = appTest('plugin-prompt-match.test.ts')
  const accepted = tableAfter(source, 'const ACCEPTED: Array<[string, string[], string[]]> = [').table
  const refusedAll = tableAfter(source, 'const REFUSED: Array<[string, string]> = [').table
  assert.ok(accepted.length >= 10 && refusedAll.length >= 10, 'the tables were not read')
  for (const [pattern] of accepted) assert.equal(promptPatternProblem(pattern), null, `the app accepts ${pattern}`)
  for (const [pattern, named] of refusedAll) assert.ok((promptPatternProblem(pattern) ?? '').includes(named), `the app refuses ${pattern} naming "${named}", this port says ${promptPatternProblem(pattern)}`)
})

test('a file viewer may not name what gets past its policy', () => {
  for (const script of ['new RTCPeerConnection()', "self['webkitRTCPeerConnection']", "link.rel = 'preconnect'", "link.rel = 'dns-prefetch'"]) {
    assert.ok(rulesOf(scanPackage(viewerPackage({ 'word/extra.js': script }))).includes('viewer/network'), script)
  }
  assert.ok(rulesOf(scanPackage(viewerPackage({ 'word/index.html': '<link rel="preconnect" href="https://a.example">' }))).includes('viewer/network'))
  assert.ok(!rulesOf(scanPackage(viewerPackage())).includes('viewer/network'))
})

const engines = { antumi: '>=0.27.0 <1.0.0' }
const staying = { background: { label: 'Inbox' } }

test('a process that stays is listed, needs an entry, an access list and the floor that keeps out hosts which drop it', () => {
  const report = scanPackage(packageOf({}, { engines, contributes: staying, ...grants() }))
  assert.equal(report.verdict, 'clean', JSON.stringify(report.findings))
  assert.deepEqual(report.indexEntry.contributes, ['background'])
  assert.deepEqual(rulesOf(scanPackage(packageOf({}, { engines, contributes: staying, access: null }))), ['access/backend-without-access'])
  assert.throws(() => scanPackage(packageOf({}, { engines, contributes: staying, entry: null, ...grants() })), /requires a node entry/)
  for (const background of [[{ label: 'Inbox' }], {}, { label: '' }, { label: 'x'.repeat(65) }]) refused({ background }, /background needs a label/)
  refused(staying, />=0\.27\.0 or later in every range for a process that stays/)
})

test('a beforeTool asked about members says so in the entry, and needs the floor even when it is false', () => {
  const guard = (members) => ({ engines, contributes: { beforeTool: { ...hook(), ...(members === undefined ? {} : { members }) } }, ...grants('conversations:content', 'tools:refuse') })
  assert.equal(scanPackage(packageOf({}, guard(true))).indexEntry.members, true)
  for (const members of [undefined, false]) assert.equal(scanPackage(packageOf({}, guard(members))).indexEntry.members, undefined)
  refused({ beforeTool: { ...hook(), members: 'yes' } }, /members must be true or false/)
  for (const members of [true, false]) refused({ beforeTool: { ...hook(), members } }, />=0\.27\.0 or later in every range for a beforeTool that has members/)
})

test('a version that starts to stay running or to be asked about members waits for a maintainer', () => {
  const version = (number, contributes) => packageOf({}, { version: number, engines, contributes, ...grants('conversations:content', 'tools:refuse') })
  const before = version('1.0.0', { beforeTool: hook() })
  assert.equal(scanPackage(version('1.1.0', { beforeTool: hook() }), { previous: before }).accessWidened, false)
  for (const contributes of [{ beforeTool: hook(), ...staying }, { beforeTool: { ...hook(), members: true } }]) assert.equal(scanPackage(version('1.1.0', contributes), { previous: before }).accessWidened, true)
})
