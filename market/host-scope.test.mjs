import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { EVENT_SCOPES, HOST_METHODS } from './host-methods.mjs'
import { SCOPES, readManifest } from './manifest-contract.mjs'
import { RULES, scanPackage } from './scan.mjs'
import { packageOf } from './fixture-packages.mjs'

const rulesOf = (report) => report.findings.map((f) => f.rule)
const grants = (...scopes) => ({ access: { antumi: scopes.map((scope) => ({ scope })), network: [], files: [], processes: [] } })
const backend = (code, manifest = {}) => scanPackage(packageOf({ 'main.mjs': code }, { contributes: { commands: [{ id: 'run', title: 'Run' }] }, ...manifest }))

test('the tables only name scopes the manifest contract knows', () => {
  for (const [method, scope] of Object.entries({ ...HOST_METHODS, ...EVENT_SCOPES })) assert.ok(scope === null || SCOPES.includes(scope), `${method} names scope ${scope}, which manifest-contract.mjs does not list`)
})

// ANTUMI_REPO=<main repository> keeps host-methods.mjs honest: every method and event the protocol
// defines must be in it with the same scope.
const repository = process.env.ANTUMI_REPO
test('the tables match the main repository protocol', { skip: repository ? false : 'set ANTUMI_REPO to the main repository to compare' }, () => {
  const source = (file) => readFileSync(path.join(repository, 'packages/protocol/src', file), 'utf8')
  assert.ok(existsSync(path.join(repository, 'packages/protocol/src/plugin-host.ts')), 'ANTUMI_REPO is not the main repository')
  const methods = new Map()
  for (const file of ['plugin-host.ts', 'plugin-host-records.ts', 'plugin-views.ts', 'plugin-page-badges.ts']) {
    for (const match of source(file).matchAll(/^ {2}'([a-zA-Z.]+)': \{.*?scope: (null|'[a-zA-Z:]+')/gms)) methods.set(match[1], match[2] === 'null' ? null : match[2].slice(1, -1))
  }
  for (const [method, scope] of methods) assert.equal(HOST_METHODS[method], scope, `host method ${method} (scope ${scope}) is missing or different in market/host-methods.mjs: refresh it from the protocol`)
  for (const method of Object.keys(HOST_METHODS)) assert.ok(methods.has(method), `market/host-methods.mjs lists ${method}, which the protocol no longer has`)
  const scopes = /PLUGIN_ACCESS_SCOPES = \[([^\]]+)\]/.exec(source('plugin-access.ts'))
  assert.ok(scopes, 'plugin-access.ts no longer lists PLUGIN_ACCESS_SCOPES: update this test')
  assert.deepEqual([...SCOPES].sort(), [...scopes[1].matchAll(/'([a-zA-Z:]+)'/g)].map((match) => match[1]).sort(), 'SCOPES in market/manifest-contract.mjs is not the protocol\'s list')
  const events = new Map([...source('plugin-events.ts').matchAll(/^ {2}'([a-zA-Z.]+)': (null|'[a-zA-Z:]+')/gm)].map((match) => [match[1], match[2] === 'null' ? null : match[2].slice(1, -1)]))
  for (const [event, scope] of events) assert.equal(EVENT_SCOPES[event], scope, `event ${event} (scope ${scope}) is missing or different in market/host-methods.mjs: refresh it from the protocol`)
  for (const event of Object.keys(EVENT_SCOPES)) assert.ok(events.has(event), `market/host-methods.mjs lists ${event}, which the protocol no longer has`)
})

test('a host call needs its scope in access.antumi', () => {
  const call = 'export const run = (context) => context.host.call("tasks.get", { id: "t" })\n'
  assert.deepEqual(rulesOf(backend(call, grants('tasks:read'))), [])
  const missing = backend(call, grants('notify'))
  assert.deepEqual(rulesOf(missing), ['host/scope-missing'])
  assert.match(missing.findings[0].excerpt, /tasks\.get needs tasks:read/)
  assert.equal(missing.verdict, 'blocked')
  assert.deepEqual(missing.detected.hostMethods, ['tasks.get'])
})

test('reading a pull request needs pullRequests:read, and gaining it widens the access', () => {
  const read = (scope, version = '1.0.0') => packageOf({ 'main.mjs': 'export const run = (c) => c.host.call("pullRequests.get", { url: "u" })\n' }, { version, contributes: { commands: [{ id: 'run', title: 'Run' }] }, ...grants(scope) })
  assert.deepEqual(rulesOf(scanPackage(read('pullRequests:read'))), [])
  const missing = scanPackage(read('workspace:read'))
  assert.deepEqual(rulesOf(missing), ['host/scope-missing'])
  assert.match(missing.findings[0].excerpt, /pullRequests\.get needs pullRequests:read/)
  const before = packageOf({ 'main.mjs': 'export const run = () => {}\n' }, { version: '1.0.0', contributes: { commands: [{ id: 'run', title: 'Run' }] }, ...grants() })
  assert.deepEqual(scanPackage(read('pullRequests:read', '1.1.0'), { previous: before }).previous.accessAdded.antumi, ['pullRequests:read'])
})

test('a method that needs no scope still needs an access list, and the storage shortcut counts', () => {
  const store = 'export const run = async ({ host }) => { await host.storage.set("k", 1); await host.call("storage.get", { key: "k" }) }\n'
  assert.deepEqual(rulesOf(backend(store, grants())), [])
  const none = backend(store, { access: null })
  assert.deepEqual([...new Set(rulesOf(none))].sort(), ['access/backend-without-access', 'host/scope-missing'])
  assert.deepEqual(none.detected.hostMethods, ['storage.get', 'storage.set'])
})

test('a host call whose method is built at run time is for a person to read', () => {
  const dynamic = backend('export const run = (c, name) => c.host.call(`tasks.${name}`, {})\n', grants('tasks:read'))
  assert.deepEqual(rulesOf(dynamic), ['host/dynamic-method'])
  assert.equal(dynamic.verdict, 'review')
})

test('a method missing from the table says to refresh it, and Function.prototype.call is left alone', () => {
  const unknown = backend('export const run = (c) => c.host.call("tasks.archive", {})\n', grants('tasks:read'))
  assert.deepEqual(rulesOf(unknown), ['host/unknown-method'])
  assert.match(RULES['host/unknown-method'][1], /newer than the scan table/)
  assert.deepEqual(rulesOf(backend('export const run = (f) => f.call(this, 1)\nconst g = (h) => h.call("plain text")\n', grants())), [])
  // An alias is still seen when it passes a real method as a literal.
  assert.deepEqual(rulesOf(backend('export const run = (c) => { const h = c.host; return h.call("tasks.get", {}) }\n', grants('notify'))), ['host/scope-missing'])
})

test('a page calls its own backend, so its host.call names no host method', () => {
  const page = 'const host = await connect()\nhost.call("list")\nhost.call("tasks.list")\nhost.call(name)\n'
  const packed = (main) => scanPackage(packageOf({ 'main.mjs': main, 'page/index.html': '<p></p>', 'page/page.js': page }, { contributes: { pages: [{ id: 'p', label: 'P', entry: 'page/index.html' }] }, ...grants() }))
  const clean = packed('export const ready = true\n')
  assert.deepEqual(rulesOf(clean), [])
  // The backend beside it is still checked.
  assert.deepEqual(rulesOf(packed('export const run = (c) => c.host.call("tasks.list", {})\n')), ['host/scope-missing'])
})

test('a subscribed event needs its scope, and declarations need an access list at all', () => {
  const events = (list, extra = {}) => scanPackage(packageOf({}, { contributes: { events: list }, ...extra }))
  assert.deepEqual(rulesOf(events(['task.statusChanged'], grants('tasks:read'))), [])
  assert.deepEqual(rulesOf(events(['task.statusChanged'], grants('notify'))), ['events/scope-missing'])
  assert.deepEqual(rulesOf(events(['plugin.installed'], grants())), [])
  assert.deepEqual(rulesOf(events(['plugin.installed'], { access: null })), ['access/backend-without-access'])
  const schedule = scanPackage(packageOf({}, { contributes: { schedules: [{ id: 'sync', every: 30 }] }, access: null }))
  assert.deepEqual(rulesOf(schedule), ['access/backend-without-access'])
  assert.equal(schedule.verdict, 'blocked')
  assert.deepEqual(rulesOf(scanPackage(packageOf({}, { contributes: { commands: [{ id: 'go', title: 'Go' }] }, access: null }))), ['access/backend-without-access'])
})

test('the phase two declarations are read as far as the scan needs', () => {
  const manifest = (contributes) => readManifest(new TextEncoder().encode(JSON.stringify({ id: 'acme.demo', version: '1.0.0', engines: { antumi: '>=0.24.0' }, entry: { runtime: 'node', main: 'main.mjs' }, contributes })))
  const full = manifest({
    settings: [{ key: 'webhook', type: 'secret', label: 'URL', required: true }],
    events: ['task.created'], schedules: [{ id: 'sync', cron: '0 9 * * *' }],
    commands: [{ id: 'go', title: 'Go' }], menus: { task: ['go'] },
    chatCommands: [{ name: 'go', description: 'Go', run: 'go' }]
  })
  assert.ok(full.manifest, JSON.stringify(full.errors))
  const refused = (contributes, pattern) => assert.match(manifest(contributes).errors?.join(';') ?? '', pattern)
  refused({ events: ['task.exploded'] }, /not a known event/)
  refused({ commands: [{ id: 'go', title: 'Go' }], menus: { task: ['other'] } }, /undeclared command other/)
  refused({ chatCommands: [{ name: 'go', description: 'Go', run: 'missing' }] }, /undeclared command missing/)
  refused({ schedules: [{ id: 'sync', every: 1 }] }, /every/)
  refused({ settings: [{ key: 'A', type: 'text', label: 'x', required: false }] }, /key/)
  refused({ commands: [{ id: 'go', title: 'A' }, { id: 'go', title: 'B' }] }, /twice/)
})

test('a setting may bind the secrets or be required unless another is filled in', () => {
  const read = (settings) => readManifest(new TextEncoder().encode(JSON.stringify({ id: 'acme.demo', version: '1.0.0', engines: { antumi: '>=0.24.0' }, entry: { runtime: 'node', main: 'main.mjs' }, contributes: { settings, commands: [{ id: 'go', title: 'Go' }] } })))
  const server = { key: 'server', type: 'url', label: 'Server', required: false, bindsCredential: true }
  const token = { key: 'token', type: 'secret', label: 'Token', required: true, requiredUnless: 'server' }
  const loud = { key: 'loud', type: 'boolean', label: 'Loud', required: false }
  assert.equal(read([server, token, loud]).errors, undefined)
  const refused = (settings, pattern) => assert.match(read(settings).errors?.join(';') ?? '', pattern)
  refused([{ ...server, bindsCredential: 'yes' }], /bindsCredential must be true or false/)
  refused([server, { ...token, bindsCredential: true }], /not on a secret/)
  refused([server, { ...token, requiredUnless: 'host' }], /names host, which is not a setting/)
  refused([server, { ...token, requiredUnless: 'token' }], /names the setting itself/)
  refused([loud, { ...token, requiredUnless: 'loud' }], /names loud, a boolean/)
  refused([server, { ...token, required: false }], /needs required: true/)
  refused([server, { ...loud, required: true, requiredUnless: 'server' }], /type other than boolean/)
  refused([server, { ...token, requiredUnless: 5 }], /must be the key of another setting/)
})

test('a new version lists the host methods and events it adds', () => {
  const version = (code, events, number) => packageOf({ 'main.mjs': code }, { version: number, contributes: { events, commands: [{ id: 'run', title: 'Run' }] }, ...grants('tasks:read', 'tasks:write', 'notify') })
  const before = version('export const a = (c) => c.host.call("tasks.get", {})\n', ['task.created'], '1.0.0')
  const after = scanPackage(version('export const a = (c) => { c.host.call("tasks.get", {}); c.host.call("tasks.create", { title: "x" }); c.host.call("notify", {}) }\n', ['task.created', 'task.deleted'], '1.1.0'), { previous: before })
  assert.deepEqual(after.previous.newHostMethods, ['notify', 'tasks.create'])
  assert.deepEqual(after.previous.newEvents, ['task.deleted'])
})
