import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { transformSync } from 'esbuild'
import { zipSync, strToU8 } from 'fflate'
import { PackageError } from './plugin-archive.mjs'
import { RULES, RULE_SET, scanPackage } from './scan.mjs'
import { packageOf } from './fixture-packages.mjs'
import { iconFileProblem } from './manifest-contract.mjs'

const run = promisify(execFile)
const rulesOf = (report) => report.findings.map((f) => f.rule)
const scan = (code, manifest = {}, options) => scanPackage(packageOf({ 'main.mjs': code }, manifest), options)
const access = (extra) => ({ access: { antumi: [], network: [], files: [], processes: [], ...extra } })

test('every rule has a block or review severity and the rule set is versioned', () => {
  assert.equal(RULE_SET, 24)
  for (const [id, [severity, message]] of Object.entries(RULES)) {
    assert.match(id, /^[a-z]+\/[a-z-]+$/)
    assert.ok(severity === 'block' || severity === 'review', id)
    assert.ok(message.length > 10, id)
  }
})

test('a clean code plugin and a clean data pack pass', () => {
  const code = scan('const r = await fetch("https://api.acme.dev/v1/items")\nconsole.log(r.status)\n', { env: ['ACME_TOKEN'], ...access({ network: ['https://api.acme.dev'] }) })
  assert.equal(code.verdict, 'clean')
  assert.equal(code.ruleSet, RULE_SET)
  assert.equal(code.package.sha256.length, 64)
  const pack = scanPackage(packageOf({ 'skills/a/SKILL.md': '# a' }, { entry: null, contributes: { skills: [{ path: 'skills/a' }] } }))
  assert.equal(pack.verdict, 'clean')
  assert.equal(pack.package.code, false)
})

test('an MCP script counts as code and is read by every code rule', () => {
  const mcp = (code, manifest = {}, name = 'srv.mjs') => scanPackage(packageOf({ 'skills/a/SKILL.md': 'x', [name]: code }, { entry: null, contributes: { skills: [{ path: 'skills/a' }], mcpServers: [{ name: 's', main: name }] }, ...manifest }))
  const clean = mcp('export const ready = true\n')
  assert.equal(clean.verdict, 'clean')
  assert.equal(clean.package.code, true)
  assert.equal(clean.indexEntry.code, true)
  assert.deepEqual(rulesOf(mcp('eval(x)')), ['dynamic/eval'])
  assert.deepEqual(rulesOf(mcp('fetch("https://api.acme.dev/x")')), ['network/undeclared-host'])
  assert.deepEqual(rulesOf(mcp('import cp from "node:child_process"')), ['process/undeclared'])
  assert.deepEqual(rulesOf(mcp('import fs from "node:fs"')), ['files/undeclared'])
  assert.deepEqual(rulesOf(mcp('const t = process.env.ACME_TOKEN')), ['env/undeclared'])
  // A script the code rules would not read is refused rather than run unscanned.
  assert.deepEqual(rulesOf(mcp('console.log(1)', {}, 'srv.ts')), ['package/mcp-main-not-script'])
  // The index must say the package has code.
  const entry = { id: 'acme.demo', version: '1.0.0', code: false, contributes: ['mcpServers', 'skills'], access: { antumi: [], network: [], files: [], processes: [] } }
  assert.ok(rulesOf(scanPackage(packageOf({ 'skills/a/SKILL.md': 'x', 'srv.mjs': 'export {}' }, { entry: null, contributes: { skills: [{ path: 'skills/a' }], mcpServers: [{ name: 's', main: 'srv.mjs' }] } }), { indexEntry: entry })).includes('index/mismatch'))
})

test('a skill is a folder with a SKILL.md, and a pet a folder', () => {
  const pack = (files, contributes) => rulesOf(scanPackage(packageOf(files, { entry: null, contributes })))
  const skills = { skills: [{ path: 'skills/a' }] }
  assert.deepEqual(pack({ 'skills/a/SKILL.md': 'x', 'skills/a/notes.md': 'x' }, skills), [])
  assert.deepEqual(pack({ 'skills/a/notes.md': 'x' }, skills), ['package/contributed-path-missing'])
  assert.deepEqual(pack({ 'skills/a.md': 'x' }, { skills: [{ path: 'skills/a.md' }] }), ['package/contributed-path-missing'])
  const pets = { pets: [{ path: 'pets/cat' }] }
  assert.deepEqual(pack({ 'pets/cat/manifest.json': '{}' }, pets), [])
  assert.deepEqual(pack({ 'pets/cats/manifest.json': '{}' }, pets), ['package/contributed-path-missing'])
})

test('package structure', () => {
  const pack = (files, manifest) => rulesOf(scanPackage(packageOf(files, { entry: null, contributes: { skills: [{ path: 'skills/a' }] }, ...manifest })))
  assert.deepEqual(pack({ 'skills/a/SKILL.md': 'x', 'tools.mjs': 'x' }), ['package/undeclared-code'])
  assert.deepEqual(pack({ 'skills/a/SKILL.md': 'x', 'srv.mjs': 'x' }, { contributes: { skills: [{ path: 'skills/a' }], mcpServers: [{ name: 's', main: 'srv.mjs' }] } }), [])
  assert.deepEqual(pack({}), ['package/contributed-path-missing'])
  assert.deepEqual(rulesOf(scanPackage(packageOf({ 'main.mjs': null }))), ['package/entry-missing'])
  assert.ok(pack({ 'skills/a/SKILL.md': 'x', '../evil.mjs': 'x' }).includes('package/path-escape'))
  assert.ok(pack({ 'skills/a/SKILL.md': 'x', 'a\\b': 'x' }).includes('package/path-escape'))
  assert.ok(pack({ 'skills/a/SKILL.md': 'x', '/abs': 'x' }).includes('package/path-escape'))
  assert.deepEqual(pack({ 'skills/a/SKILL.md': 'x', 'lib/a.node': 'x' }), ['package/native-binary'])
  assert.deepEqual(pack({ 'skills/a/SKILL.md': 'x', 'data.bin': Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 1) }), ['package/native-binary'])
  assert.deepEqual(pack({ 'skills/a/SKILL.md': 'x', 'blob': Uint8Array.of(0xcf, 0xfa, 0xed, 0xfe, 7, 0) }), ['package/native-binary'])
  const pe = new Uint8Array(0x100)
  pe.set([0x4d, 0x5a], 0)
  pe[0x3c] = 0x80
  pe.set([0x50, 0x45, 0, 0], 0x80)
  assert.deepEqual(pack({ 'skills/a/SKILL.md': 'x', 'tool.dat': pe }), ['package/native-binary'])
  assert.deepEqual(pack({ 'skills/a/SKILL.md': 'x', 'run.sh': '#!/bin/sh' }), ['package/executable-file'])
  assert.deepEqual(pack({ 'skills/a/SKILL.md': 'x', 'page.html': '<script>x</script>' }), ['package/markup-script'])
})

test('symlinks and executable bits are found in the ZIP directory', () => {
  const entries = {
    'manifest.json': strToU8(JSON.stringify({ id: 'acme.demo', version: '1.0.0', engines: { antumi: '>=0.20.0' }, contributes: { skills: [{ path: 'a' }] } })),
    'a/SKILL.md': strToU8('x'),
    link: [strToU8('/etc/passwd'), { os: 3, attrs: (0o120777 << 16) >>> 0 }],
    tool: [strToU8('x'), { os: 3, attrs: (0o100755 << 16) >>> 0 }]
  }
  const report = scanPackage(zipSync(entries))
  assert.deepEqual(rulesOf(report).sort(), ['package/executable-file', 'package/symlink'])
})

test('unreadable packages throw', () => {
  assert.throws(() => scanPackage(new Uint8Array(10)), PackageError)
  assert.throws(() => scanPackage(zipSync({ 'a.txt': strToU8('x') })), /manifest\.json is missing/)
  assert.throws(() => scanPackage(zipSync({ 'manifest.json': strToU8('{') })), /not valid/)
  assert.throws(() => scanPackage(packageOf({}, { access: { network: ['http://a.com'] } })), /access\.network/)
  assert.throws(() => scanPackage(packageOf({}, { access: { antumi: [{ scope: 'root' }] } })), /known scope/)
  assert.throws(() => scanPackage(packageOf({}, { contributes: { widgets: [{}] } })), /not a known kind/)
  const many = Object.fromEntries(Array.from({ length: 2049 }, (_, i) => [`f${i}.txt`, strToU8('x')]))
  assert.throws(() => scanPackage(zipSync({ ...many, 'manifest.json': strToU8('{}') })), /2048/)
  assert.throws(() => scanPackage(zipSync({ 'big.txt': new Uint8Array(33 * 1024 * 1024) })), /32 MiB/)
})

test('a lying size in the ZIP directory is caught', () => {
  const bytes = packageOf({ 'main.mjs': 'export const x = 1\n'.repeat(2000) })
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  for (let i = 0; i < bytes.length - 30; i++) {
    if (view.getUint32(i, true) === 0x02014b50 && view.getUint32(i + 24, true) > 1000) view.setUint32(i + 24, 10, true)
    if (view.getUint32(i, true) === 0x04034b50 && view.getUint32(i + 22, true) > 1000) view.setUint32(i + 22, 10, true)
  }
  assert.throws(() => scanPackage(bytes), /does not match/)
})

test('code that does not parse, is minified or is obfuscated', () => {
  assert.ok(rulesOf(scan('const = ;')).includes('code/parse-error'))
  const readable = Array.from({ length: 60 }, (_, i) => `export function handler${i}(input) {\n  const value = input.items.map((item) => item.name + ${i})\n  return value.filter(Boolean)\n}\n`).join('\n')
  assert.equal(scan(readable).verdict, 'clean')
  const minified = transformSync(readable, { minify: true, format: 'esm' }).code
  assert.ok(rulesOf(scan(minified)).includes('code/minified'))
  const mangled = Array.from({ length: 8 }, (_, i) => `var _0x${(0x1a2b + i).toString(16)} = [${i}]\n`).join('')
  assert.ok(rulesOf(scan(mangled + readable)).includes('code/obfuscated'))
  const escaped = `const s = "${'\\x68\\x74\\x74\\x70'.repeat(40)}"\n` + readable
  assert.ok(rulesOf(scan(escaped)).includes('code/obfuscated'))
  const cjk = `export const label = "${'\\u8BF7\\u586B\\u5199'.repeat(200)}"\n` + readable
  assert.equal(scan(cjk).verdict, 'clean')
  const blob = scan(`export const data = "${'QUJD'.repeat(400)}"\n` + readable)
  assert.deepEqual(rulesOf(blob), ['code/encoded-blob'])
  assert.equal(blob.verdict, 'review')
})

test('dynamic code', () => {
  const cases = {
    'dynamic/eval': 'eval(input)',
    'dynamic/function-constructor': 'const f = new Function("a", body)',
    'dynamic/import': 'await import(name)',
    'dynamic/require': 'require(name)',
    'dynamic/vm': 'import vm from "node:vm"; vm.runInNewContext(x)',
    'dynamic/webassembly': 'await WebAssembly.instantiate(bytes)',
    'dynamic/process-binding': 'process.binding("fs")',
    'dynamic/module-load': 'Module._load("x")'
  }
  for (const [rule, code] of Object.entries(cases)) assert.ok(rulesOf(scan(code)).includes(rule), rule)
  assert.ok(rulesOf(scan('(0, eval)("x")')).includes('dynamic/eval'))
  assert.ok(rulesOf(scan('__require(name)')).includes('dynamic/require'))
  assert.deepEqual(rulesOf(scan('import("node:path"); require("path"); const x = { eval: 1 }')), [])
})

test('network hosts', () => {
  const hosts = (code, manifest) => scan(code, manifest).findings.filter((f) => f.rule.startsWith('network/')).map((f) => `${f.rule} ${f.key.split('|')[2]}`)
  assert.deepEqual(hosts('fetch("https://api.acme.dev/x")', access({ network: ['https://api.acme.dev'] })), [])
  assert.deepEqual(hosts('fetch("https://api.acme.dev/x")'), ['network/undeclared-host https://api.acme.dev'])
  // Origins match exactly: another port is not covered; a sibling host of the site is a review.
  assert.deepEqual(hosts('fetch("https://acme.dev/x")', access({ network: ['https://api.acme.dev'] })), ['network/same-site-host https://acme.dev'])
  assert.deepEqual(hosts('fetch("https://api.acme.dev:8443/x")', access({ network: ['https://api.acme.dev'] })), ['network/same-site-host https://api.acme.dev:8443'])
  assert.deepEqual(hosts('fetch("https://api.acme.dev:443/x")', access({ network: ['https://api.acme.dev'] })), [])
  assert.deepEqual(hosts('new WebSocket("wss://api.acme.dev/live")', access({ network: ['https://api.acme.dev'] })), [])
  const site = { browserSites: [{ id: 'acme', origin: 'https://app.acme.dev', requestOrigins: ['https://cdn.acme.dev'], loginPath: '/login' }] }
  assert.deepEqual(hosts('fetch("https://app.acme.dev/x"); fetch("https://cdn.acme.dev/y")', site), [])
  assert.deepEqual(hosts('fetch("http://api.acme.dev/x")', access({ network: ['https://api.acme.dev'] })), ['network/plain-http http://api.acme.dev'])
  assert.deepEqual(hosts('fetch("http://localhost:3000/x"); fetch("http://127.0.0.1/x"); fetch("https://example.com/")'), [])
  assert.deepEqual(hosts('fetch(`https://${host}/x`)'), ['network/dynamic-host https://'])
  assert.deepEqual(hosts('fetch("https://" + host)'), ['network/dynamic-host https://'])
  assert.deepEqual(hosts('const ok = url.startsWith("https://") || url.startsWith(`wss://`)'), [])
  assert.deepEqual(hosts('fetch(`https://api.acme.dev${path}`)', access({ network: ['https://api.acme.dev'] })), [])
  assert.deepEqual(hosts('fetch(`http://localhost:${port}/x`)'), [])
  // Documentation links and namespace identifiers are quiet or only a review.
  assert.deepEqual(hosts('const m = "See https://docs.acme.dev/errors for details"'), ['network/mentioned-host https://docs.acme.dev'])
  assert.deepEqual(hosts('const m = "See http://docs.acme.dev/errors for details"'), ['network/mentioned-plain-http http://docs.acme.dev'])
  assert.deepEqual(hosts('const a = "http://www.w3.org/2000/svg", b = "https://json-schema.org/draft/schema", c = "http://x.org/a.dtd", d = "use http:// or https://"'), [])
  assert.equal(scan('const m = "See https://docs.acme.dev/errors"').verdict, 'review')
  // Template pieces after the head are not read, string pieces are.
  assert.deepEqual(hosts('const a = `${base}/v1`, b = "ht" + "tp://x.dev"'), [])
  const remote = scanPackage(packageOf({}, { contributes: { mcpServers: [{ name: 'r', url: 'https://mcp.acme.dev/sse' }] } }))
  assert.deepEqual(remote.findings.map((f) => f.rule), ['network/undeclared-host'])
  const declared = scanPackage(packageOf({}, { contributes: { mcpServers: [{ name: 'r', url: 'https://mcp.acme.dev/sse' }] }, ...access({ network: ['https://mcp.acme.dev'] }) }))
  assert.equal(declared.verdict, 'clean')
})

test('a host of a declared site is a review, anything else stays a block', () => {
  const run = (url, declared) => scan(`fetch(${JSON.stringify(url)})`, access({ network: declared })).findings.filter((f) => f.rule.startsWith('network/')).map((f) => f.rule)
  const same = 'network/same-site-host'
  const other = 'network/undeclared-host'
  const table = [
    ['https://www.tapd.cn/1/x', ['https://api.tapd.cn'], same],
    ['https://linear.app/settings', ['https://api.linear.app'], same],
    ['https://evil.dev/x', ['https://api.acme.dev'], other],
    ['https://acme.dev.evil.dev/x', ['https://api.acme.dev'], other],
    ['https://notacme.dev/x', ['https://api.acme.dev'], other],
    ['https://www.acme.com.cn/x', ['https://api.acme.com.cn'], same],
    ['https://other.com.cn/x', ['https://api.acme.com.cn'], other],
    ['https://www.acme.co.uk/x', ['https://api.acme.co.uk'], same],
    ['https://b.co.uk/x', ['https://a.co.uk'], other],
    ['https://10.0.0.2/x', ['https://10.0.0.1'], other],
    ['https://10.0.0.1:8443/x', ['https://10.0.0.1'], other]
  ]
  for (const [url, declared, rule] of table) assert.deepEqual(run(url, declared), [rule], `${url} against ${declared}`)
  // A declared origin on a shared-hosting domain never covers a sibling, for every family on the list.
  for (const domain of ['github.io', 'githubusercontent.com', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app', 'herokuapp.com', 'web.app', 'firebaseapp.com', 'appspot.com', 'cloudfront.net', 'amazonaws.com', 'azurewebsites.net', 'blob.core.windows.net', 'r2.dev', 'myqcloud.com', 'aliyuncs.com', 'bcebos.com', 'glitch.me', 'repl.co', 'ngrok.io', 'ngrok-free.app', 'trycloudflare.com']) {
    assert.deepEqual(run(`https://other.${domain}/x`, [`https://mine.${domain}`]), [other], domain)
    assert.deepEqual(run(`https://a.b.${domain}/x`, [`https://mine.${domain}`]), [other], domain)
  }
  // A longer string naming a host stays the quiet kind.
  assert.deepEqual(scan('const m = "See https://docs.acme.dev/e"', access({ network: ['https://api.acme.dev'] })).findings.filter((f) => f.rule.startsWith('network/')).map((f) => f.rule), ['network/mentioned-host'])
  assert.equal(scan('fetch("https://www.acme.dev/x")', access({ network: ['https://api.acme.dev'] })).verdict, 'review')
})

test('processes, files and raw sockets, in every import form', () => {
  const forms = {
    'process/undeclared': ['import cp from "node:child_process"', 'import { fork } from "child_process"', 'const cp = require("child_process")', 'const cp = __require("node:child_process")', 'const cp = await import("worker_threads")', 'export * from "cluster"', 'process.getBuiltinModule("child_process")', 'createRequire(import.meta.url)("child_process")'],
    'files/undeclared': ['import fs from "fs"', 'import { readFile } from "node:fs/promises"', 'const fs = __require("fs")', 'const fs = await import("fs/promises")'],
    'network/raw-socket': ['import net from "node:net"', 'const t = require("tls")']
  }
  for (const [rule, list] of Object.entries(forms)) for (const code of list) assert.ok(rulesOf(scan(code)).includes(rule), code)
  const declared = access({ processes: ['git'], files: [{ path: '~/.acme', mode: 'read' }] })
  assert.deepEqual(rulesOf(scan('import cp from "node:child_process"; import fs from "node:fs/promises"', declared)), [])
  assert.deepEqual(rulesOf(scan('import path from "node:path"; import { createHash } from "crypto"')), [])
})

test("Antumi's own data folder", () => {
  const files = { files: [{ path: '~/.acme', mode: 'read' }] }
  const flagged = (code, manifest = access(files)) => rulesOf(scan(code, manifest)).includes('files/antumi-data')
  for (const code of ['join(homedir(), ".antumi")', 'open("~/.antumi/tasks.db")', 'open(`${home}/.antumi/core.json`)', 'open(`${home}/.antumi`)', 'open("C:\\\\Users\\\\me\\\\.antumi\\\\core.json")']) assert.ok(flagged(code), code)
  for (const code of ['open("~/.antumi-notes/a.md")', 'fetch("https://api.acme.dev/x.antumi")', 'throw new Error("Move your files out of ~/.antumi first")', 'join(dataDir, "cache.json")']) assert.ok(!flagged(code), code)
  assert.equal(scan('open("~/.antumi/tasks.db")', access(files)).verdict, 'blocked')
  assert.ok(flagged('x', access({ files: [{ path: '~/.antumi', mode: 'write' }] })))
})

test('environment variables', () => {
  const env = (code, manifest) => scan(code, manifest).findings.filter((f) => f.rule.startsWith('env/')).map((f) => `${f.rule} ${f.key.split('|')[2]}`)
  assert.deepEqual(env('const t = process.env.ACME_TOKEN', { env: ['ACME_TOKEN'] }), [])
  assert.deepEqual(env('const t = process.env.ACME_TOKEN'), ['env/undeclared ACME_TOKEN'])
  assert.deepEqual(env('const t = process.env["ACME_TOKEN"]'), ['env/undeclared ACME_TOKEN'])
  assert.deepEqual(env('const { A, B: b } = process.env'), ['env/undeclared A', 'env/undeclared B'])
  assert.deepEqual(env('process.env.NODE_ENV'), ['env/runtime-variable NODE_ENV'])
  assert.deepEqual(env('process.env[name]'), ['env/dynamic-read dynamic'])
  // Antumi hands the backend entry only the declared variables; an MCP script or another file gets more.
  const elsewhere = (code, name) => scanPackage(packageOf({ 'main.mjs': 'export {}', [name]: code }, name === 'srv.mjs' ? { contributes: { sources: [], mcpServers: [{ name: 's', main: name }] } } : {})).findings.filter((f) => f.rule.startsWith('env/')).map((f) => `${f.rule} ${f.key.split('|')[2]}`)
  assert.deepEqual(env('const e = options.env ?? process.env; const all = { ...process.env }; Object.keys(process.env)'), [])
  assert.deepEqual(elsewhere('const all = { ...process.env }', 'srv.mjs'), ['env/whole-object whole'])
  assert.deepEqual(elsewhere('Object.keys(process.env)', 'lib/helper.mjs'), ['env/whole-object whole'])
  assert.deepEqual(env('process.env.ACME_TOKEN = "x"'), [])
})

test('the manifest must equal the index entry', () => {
  const entry = { id: 'acme.demo', version: '1.0.0', code: true, contributes: ['sources'], access: { antumi: [], network: ['https://api.acme.dev'], files: [], processes: [] } }
  const manifest = access({ network: ['https://api.acme.dev'] })
  assert.equal(scan('x', manifest, { indexEntry: entry }).verdict, 'clean')
  const wrong = scan('x', manifest, { indexEntry: { ...entry, version: '1.0.1', code: false, access: { ...entry.access, network: [] } } })
  assert.deepEqual(rulesOf(wrong), ['index/mismatch', 'index/mismatch', 'index/mismatch'])
  assert.equal(wrong.verdict, 'blocked')
})

test('the index copies the manifest\'s icon, and must agree with it', () => {
  const icon = { path: 'M4 10h12' }
  const entry = { id: 'acme.demo', version: '1.0.0', code: true, contributes: ['sources'], access: { antumi: [], network: ['https://api.acme.dev'], files: [], processes: [] } }
  const manifest = { ...access({ network: ['https://api.acme.dev'] }), icon }
  const report = scan('x', manifest, { indexEntry: { ...entry, icon } })
  assert.equal(report.verdict, 'clean')
  assert.deepEqual(report.indexEntry.icon, icon)
  assert.deepEqual(rulesOf(scan('x', manifest, { indexEntry: entry })), ['index/mismatch'])
  assert.equal(scan('x', access({ network: ['https://api.acme.dev'] }), {}).indexEntry.icon, undefined)
})

test('a solid mark is listed with fill, and fill false is the same as none', () => {
  const mark = { path: 'M12 .297c-6.63 0-12 5.373-12 12', fill: true }
  const entry = { id: 'acme.demo', version: '1.0.0', code: true, contributes: ['sources'], access: { antumi: [], network: ['https://api.acme.dev'], files: [], processes: [] } }
  const report = scan('x', { ...access({ network: ['https://api.acme.dev'] }), icon: mark }, { indexEntry: { ...entry, icon: mark } })
  assert.equal(report.verdict, 'clean')
  assert.deepEqual(report.indexEntry.icon, mark)
  const stroke = { path: 'M4 10h12' }
  assert.equal(scan('x', { ...access({ network: ['https://api.acme.dev'] }), icon: { ...stroke, fill: false } }, { indexEntry: { ...entry, icon: stroke } }).verdict, 'clean')
  assert.deepEqual(rulesOf(scan('x', { ...access({ network: ['https://api.acme.dev'] }), icon: stroke }, { indexEntry: { ...entry, icon: mark } })), ['index/mismatch'])
})

test('a page goes in the sidebar or, for one page at most, in the settings', () => {
  const page = (id, placement) => ({ id, label: id, entry: `${id}/index.html`, ...(placement ? { placement } : {}) })
  const files = { 'one/index.html': '<p>1</p>', 'two/index.html': '<p>2</p>' }
  assert.equal(scanPackage(packageOf({ 'main.mjs': 'export {}', ...files }, { ...access(), contributes: { pages: [page('one', 'settings'), page('two')] } })).verdict, 'clean')
  assert.throws(() => scanPackage(packageOf({ 'main.mjs': 'export {}', ...files }, { ...access(), contributes: { pages: [page('one', 'settings'), page('two', 'settings')] } })), /only one page/)
  assert.throws(() => scanPackage(packageOf({ 'main.mjs': 'export {}', ...files }, { ...access(), contributes: { pages: [page('one', 'window')] } })), /placement/)
})

test('a manifest whose icon is markup is an invalid package', () => {
  assert.throws(() => scan('x', { ...access({ network: ['https://api.acme.dev'] }), icon: { path: '<svg onload="x"/>' } }), /icon/)
})

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#E24329" d="M0 0h24v24H0z"/></svg>'
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52)
const dataOf = (type, bytes) => ({ data: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` })
const withIcon = (file, bytes, options, icon = { file }) => scanPackage(packageOf({ 'main.mjs': 'x', ...(bytes === undefined ? {} : { [file]: bytes }) }, { ...access({ network: ['https://api.acme.dev'] }), icon }), options)
const iconEntry = { id: 'acme.demo', version: '1.0.0', code: true, contributes: ['sources'], access: { antumi: [], network: ['https://api.acme.dev'], files: [], processes: [] } }

test('a shipped icon file is listed as a data URL of its bytes and must agree with the index', () => {
  const svg = withIcon('assets/logo.svg', SVG)
  assert.equal(svg.verdict, 'clean')
  assert.deepEqual(svg.indexEntry.icon, dataOf('image/svg+xml', new TextEncoder().encode(SVG)))
  const png = withIcon('logo.png', PNG)
  assert.deepEqual(png.indexEntry.icon, dataOf('image/png', PNG))
  assert.equal(withIcon('logo.png', PNG, { indexEntry: { ...iconEntry, icon: png.indexEntry.icon } }).verdict, 'clean')
  // The data form is compared exactly: another file, the path form or no icon is a mismatch.
  assert.deepEqual(rulesOf(withIcon('logo.png', PNG, { indexEntry: { ...iconEntry, icon: dataOf('image/png', Uint8Array.of(...PNG, 0)) } })), ['index/mismatch'])
  assert.deepEqual(rulesOf(withIcon('logo.png', PNG, { indexEntry: { ...iconEntry, icon: { path: 'M4 10h12' } } })), ['index/mismatch'])
  assert.deepEqual(rulesOf(withIcon('logo.png', PNG, { indexEntry: iconEntry })), ['index/mismatch'])
  assert.deepEqual(rulesOf(scan('x', access({ network: ['https://api.acme.dev'] }), { indexEntry: { ...iconEntry, icon: png.indexEntry.icon } })), ['index/mismatch'])
  // An XML declaration, comments, a BOM, gradients and same-file references are all fine.
  const plain = '\ufeff<?xml version="1.0" encoding="UTF-8"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24"><defs><linearGradient id="g"/><path id="p" d="M0 0h1"/></defs><g clip-path="url(#g)" style="fill: url( \'#g\' )"><use href="#p"/><use xlink:href="#p"/></g></svg>'
  assert.equal(iconFileProblem('a.svg', new TextEncoder().encode(plain)), null)
  const largest = `<svg><!--${'x'.repeat(16 * 1024 - 18)}--></svg>`
  assert.equal(largest.length, 16 * 1024)
  assert.equal(iconFileProblem('a.svg', new TextEncoder().encode(largest)), null)
})

test('an icon file the app would refuse makes the package invalid', () => {
  const svg = (inner, attributes = '') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${attributes}>${inner}</svg>`
  const hostile = {
    script: svg('<script>alert(1)</script>'),
    'upper-case script': svg('<SCRIPT>alert(1)</SCRIPT>'),
    'prefixed script': svg('<svg:script>alert(1)</svg:script>'),
    foreignObject: svg('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>'),
    onload: svg('<path d="M0 0"/>', ' onload="alert(1)"'),
    'event on a child': svg('<path d="M0 0" ONCLICK = "x()"/>'),
    'external href': svg('<a href="https://evil.dev"><path d="M0 0"/></a>'),
    'javascript xlink:href': svg('<a xlink:href="javascript:alert(1)"><path d="M0 0"/></a>'),
    'external use': svg('<use href="other.svg#mark"/>'),
    'external url()': svg('<path style="fill:url(https://evil.dev/x)" d="M0 0"/>'),
    'imported style': svg('<style>@import url("https://evil.dev/a.css");</style>'),
    'import without url()': svg('<style>@import "https://evil.dev/a.css";</style>'),
    'escaped url(': svg('<path style="fill:\\75 rl(https://evil.dev/x)" d="M0 0"/>'),
    'image, even same-file': svg('<image href="#a"/>'),
    'image from a data URL': svg('<image href="data:image/png;base64,AAAA"/>'),
    entity: '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]>' + svg('&x;'),
    'bare entity': '<!ENTITY x SYSTEM "file:///etc/passwd">' + svg(''),
    'not an svg root': `<html>${svg('')}</html>`,
    'stylesheet instruction': '<?xml-stylesheet href="#s"?>' + svg(''),
    'not UTF-8': Uint8Array.of(0x3c, 0x73, 0x76, 0x67, 0xff, 0xfe, 0x3e),
    'PNG bytes named .svg': PNG,
    oversized: `<svg><!--${'x'.repeat(16 * 1024)}--></svg>`
  }
  for (const [name, content] of Object.entries(hostile)) {
    assert.throws(() => withIcon('logo.svg', content), (error) => error instanceof PackageError && /^icon file logo\.svg /.test(error.message), name)
  }
  assert.throws(() => withIcon('logo.png', SVG), /logo\.png is not a PNG/)
  assert.throws(() => withIcon('logo.png', PNG.slice(0, 7)), /not a PNG/)
  assert.throws(() => withIcon('logo.png', Uint8Array.of(...PNG, ...new Uint8Array(16 * 1024))), /at most 16 KiB/)
  assert.throws(() => withIcon('logo.svg', undefined), /icon file logo\.svg is not in the package/)
  // The path is held to the rules of every contributed file, and to the two image types.
  for (const file of ['../logo.svg', '/logo.svg', 'assets\\logo.svg', './logo.svg', 'a/../logo.svg', 'C:/logo.svg', 'logo.gif', 'logo.SVG', 'logo.svg\0.png', '']) {
    assert.throws(() => withIcon(file, undefined), /icon must be/, JSON.stringify(file))
  }
  assert.throws(() => withIcon('logo.svg', SVG, {}, { file: 'logo.svg', fill: true }), /icon must be/)
  assert.throws(() => withIcon('logo.svg', SVG, {}, { file: 'logo.svg', path: 'M0 0' }), /icon must be/)
})

test('a new version is compared with the previous one', () => {
  const before = packageOf({ 'main.mjs': 'import path from "node:path"; fetch("https://api.acme.dev/x")' }, { env: ['A'], ...access({ network: ['https://api.acme.dev'], antumi: [{ scope: 'tasks:read' }] }) })
  const same = scanPackage(packageOf({ 'main.mjs': 'import path from "node:path"; fetch("https://api.acme.dev/y")', 'extra.md': 'x' }, { version: '1.0.1', env: ['A'], ...access({ network: ['https://api.acme.dev'], antumi: [{ scope: 'tasks:read' }] }) }), { previous: before })
  assert.equal(same.accessWidened, false)
  assert.equal(same.verdict, 'clean')
  assert.deepEqual(same.previous.filesAdded, ['extra.md'])
  assert.equal(same.previous.version, '1.0.0')
  const wider = scanPackage(packageOf({ 'main.mjs': 'import cp from "node:child_process"; fetch("https://api.acme.dev/x"); fetch("https://other.dev/")' }, { env: ['A', 'B'], ...access({ network: ['https://api.acme.dev', 'https://other.dev'], antumi: [{ scope: 'tasks:read' }, { scope: 'tasks:write' }], processes: ['git'], files: [{ path: '~/x', mode: 'write' }] }) }), { previous: before })
  assert.equal(wider.accessWidened, true)
  assert.deepEqual(wider.previous.accessAdded.antumi, ['tasks:write'])
  assert.deepEqual(wider.previous.accessAdded.network, ['https://other.dev'])
  assert.deepEqual(wider.previous.accessAdded.processes, ['git'])
  assert.deepEqual(wider.previous.accessAdded.env, ['B'])
  assert.deepEqual(wider.previous.newModules, ['child_process'])
  assert.deepEqual(wider.previous.newHosts, ['https://other.dev'])
  const other = scanPackage(packageOf({}, { id: 'acme.other' }), { previous: before })
  assert.ok(rulesOf(other).includes('index/previous-mismatch'))
  // A pack that gains code widens access even though no list grew.
  const pack = packageOf({ 'a/SKILL.md': 'x' }, { entry: null, contributes: { skills: [{ path: 'a' }] } })
  const grown = packageOf({ 'a/SKILL.md': 'x', 'main.mjs': 'export {}' }, { contributes: { skills: [{ path: 'a' }] } })
  assert.equal(scanPackage(grown, { previous: pack }).accessWidened, true)
})

test('review findings already in the previous version do not need a person again', () => {
  const code = 'const m = "See https://docs.acme.dev/e"\n'
  const first = scan(code)
  assert.equal(first.verdict, 'review')
  const again = scanPackage(packageOf({ 'main.mjs': code + 'export const more = 1\n' }, { version: '1.0.1' }), { previous: packageOf({ 'main.mjs': code }) })
  assert.equal(again.verdict, 'clean')
  assert.equal(again.summary.knownReview, 1)
  const worse = scanPackage(packageOf({ 'main.mjs': code + 'const n = "See https://help.acme.dev/e"\n' }, { version: '1.0.1' }), { previous: packageOf({ 'main.mjs': code }) })
  assert.equal(worse.verdict, 'review')
})

test('findings carry short excerpts, never whole files', () => {
  const long = 'eval("' + 'a'.repeat(5000) + '")'
  const finding = scan(long).findings.find((f) => f.rule === 'dynamic/eval')
  assert.ok(finding.excerpt.length <= 120)
  assert.equal(finding.line, 1)
  const lines = scan('const a = 1\n\n\neval(x)\n').findings[0]
  assert.equal(lines.line, 4)
})

test('the command line reports the verdict through its exit code and files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'market-scan-'))
  const cli = fileURLToPath(new URL('./scan.mjs', import.meta.url))
  const call = (...args) => run(process.execPath, [cli, ...args]).then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }))
  await writeFile(path.join(dir, 'clean.zip'), packageOf())
  await writeFile(path.join(dir, 'bad.zip'), packageOf({ 'main.mjs': 'eval(x)' }))
  await writeFile(path.join(dir, 'broken.zip'), 'nope')
  const json = path.join(dir, 'r.json')
  const markdown = path.join(dir, 'r.md')
  assert.equal((await call(path.join(dir, 'clean.zip'))).code, 0)
  const bad = await call(path.join(dir, 'bad.zip'), '--json', json, '--markdown', markdown, '--previous', path.join(dir, 'clean.zip'))
  assert.equal(bad.code, 1)
  assert.match(bad.stdout, /blocked/)
  const report = JSON.parse(await readFile(json, 'utf8'))
  assert.equal(report.verdict, 'blocked')
  assert.equal(report.ruleSet, RULE_SET)
  const text = await readFile(markdown, 'utf8')
  assert.match(text, /^## Scan: acme\.demo 1\.0\.0\n\n\*\*Blocked/)
  assert.match(text, /### Findings[\s\S]*dynamic\/eval[\s\S]*### Access it asks for[\s\S]*### Since the previous version/)
  assert.equal((await call(path.join(dir, 'broken.zip'))).code, 2)
  assert.equal((await call(path.join(dir, 'missing.zip'))).code, 2)
  assert.equal((await call()).code, 2)
  const entry = JSON.stringify({ id: 'acme.demo', version: '9.9.9', code: true, contributes: ['sources'], access: { antumi: [], network: [], files: [], processes: [] } })
  assert.equal((await call(path.join(dir, 'clean.zip'), '--index-entry', entry)).code, 1)
})

const plugins = fileURLToPath(new URL('../plugins/', import.meta.url))
const built = existsSync(plugins) ? readdirSync(plugins).flatMap((slug) => (existsSync(`${plugins}${slug}/dist`) ? readdirSync(`${plugins}${slug}/dist`).filter((n) => n.endsWith('.zip')).map((n) => `${plugins}${slug}/dist/${n}`) : [])) : []

// Only a person can judge the script tag every frame's HTML has, and the tables in pdf.js's image decoders.
test('none of the real built plugins trips a readable-code rule', { skip: built.length ? false : 'run npm run build first' }, () => {
  assert.equal(built.length, 13)
  for (const zip of built) {
    const report = scanPackage(new Uint8Array(readFileSync(zip)))
    const code = report.findings.filter((f) => f.rule.startsWith('code/') || f.rule.startsWith('dynamic/') || (f.rule.startsWith('package/') && f.rule !== 'package/markup-script'))
      .filter((f) => !(report.package.id === 'antumi.pdf-viewer' && f.rule === 'code/encoded-blob'))
    assert.deepEqual(code, [], zip)
  }
})

test('networkFromSettings is validated, compared with the index and counts as new access', () => {
  assert.throws(() => scanPackage(packageOf({}, access({ networkFromSettings: false }))), /networkFromSettings/)
  const settings = access({ networkFromSettings: true })
  assert.equal(scan('x', settings).access.networkFromSettings[0], 'true')
  const entry = { id: 'acme.demo', version: '1.0.0', code: true, contributes: ['sources'], access: { antumi: [], network: [], files: [], processes: [] } }
  assert.deepEqual(rulesOf(scan('x', settings, { indexEntry: entry })), ['index/mismatch'])
  assert.equal(scan('x', settings, { indexEntry: { ...entry, access: { ...entry.access, networkFromSettings: true } } }).verdict, 'clean')
  // It does not cover hosts written in the code.
  assert.deepEqual(rulesOf(scan('fetch("https://api.acme.dev/x")', settings)), ['network/undeclared-host'])
  const before = packageOf({}, access({}))
  assert.equal(scanPackage(packageOf({}, { version: '1.0.1', ...settings }), { previous: before }).accessWidened, true)
})

test('a previous version with no access field is only widened by new Antumi scopes', () => {
  const before = packageOf({}, { access: null })
  const declared = (extra) => scanPackage(packageOf({}, { version: '1.0.1', ...access(extra) }), { previous: before })
  assert.equal(declared({ network: ['https://api.acme.dev'], files: [{ path: '~/x', mode: 'read' }], processes: ['git'], networkFromSettings: true }).accessWidened, false)
  assert.equal(declared({ antumi: [{ scope: 'tasks:read' }] }).accessWidened, true)
})
