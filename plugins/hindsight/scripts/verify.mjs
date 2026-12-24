import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { PluginManifest } from '@antumi/plugin-sdk'
import { unzipSync } from 'fflate'
import { scanPackage } from '../../../market/scan.mjs'

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const archive = await readFile(new URL(`../dist/${pkg.name}-${pkg.version}.zip`, import.meta.url))
const files = unzipSync(archive)
const manifest = PluginManifest.parse(JSON.parse(Buffer.from(files['manifest.json']).toString('utf8')))
assert.deepEqual(Object.keys(files).sort(), ['icon.svg', 'main.mjs', 'manifest.json'])
assert.equal(manifest.id, 'antumi.hindsight')
assert.equal(manifest.version, pkg.version)
const report = scanPackage(archive)
assert.equal(report.verdict, 'clean', JSON.stringify(report.findings))

const directory = await mkdtemp(path.join(tmpdir(), 'antumi-hindsight-package-'))
try {
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(directory, name), bytes)
  // The cloud's address is fixed, so there the bundled backend is run with fetch answering in its place.
  const stub = path.join(directory, 'hindsight-stub.mjs')
  await writeFile(stub, `const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (!url.startsWith('https://api.hindsight.ai/')) return real(url, init)
    if (init.headers.Authorization !== 'Bearer package-test-key') return new Response('{}', { status: 401 })
    return new Response(JSON.stringify(url.endsWith('/recall') ? { results: [{ id: 'a-1', text: 'likes tea' }] } : { success: true }))
  }\n`)
  // Antumi starts one process per call: a handshake, then the operation.
  async function run(method, params) {
    const child = spawn(process.execPath, ['--import', pathToFileURL(stub).href, path.join(directory, 'main.mjs')], { cwd: directory, env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] })
    const closed = once(child, 'close')
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text })
    const timer = setTimeout(() => child.kill(), 10_000)
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    async function call(id, method, params) {
      child.stdin.write(JSON.stringify({ type: 'call', id, method, params }) + '\n')
      const answer = await lines.next()
      assert.equal(answer.done, false, `Plugin exited before replying: ${stderr}`)
      const message = JSON.parse(answer.value)
      assert.equal(message.type, 'result', JSON.stringify(message))
      return message.result
    }
    try {
      assert.equal((await call('hello', 'handshake', { protocolVersion: 1 })).id, manifest.id)
      const result = await call('operation', method, params)
      child.stdin.end()
      const [code] = await closed
      assert.equal(code, 0, stderr)
      assert.equal(stderr, '')
      return result
    } finally {
      clearTimeout(timer)
      if (child.exitCode === null) child.kill()
    }
  }
  const context = { settings: { bankId: 'antumi', maxTokens: '500', remember: true, agentWrites: false }, secrets: { apiKey: 'package-test-key' }, locale: 'en', dataDir: directory }
  assert.deepEqual(await run('memoryRecall', { text: 'what do I drink?', context }), { title: '1 memory', text: '- likes tea' })
  await run('memoryRemember', { text: 'I drink tea', context })
  assert.deepEqual(await run('tool', { name: 'hindsight_recall', args: { query: 'drinks' }, context }), { text: '- likes tea' })
  assert.equal((await run('tool', { name: 'hindsight_retain', args: { text: 'x' }, context })).isError, true)
  // A self-hosted server is an address like any other: a real one answers on this computer.
  const asked = []
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8').on('data', (part) => { body += part }).on('end', () => {
      asked.push({ path: request.url, authorization: request.headers.authorization, body: JSON.parse(body) })
      response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ success: true, results: [{ id: 'b-2', text: 'likes coffee' }] }))
    })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const own = { ...context, settings: { ...context.settings, serverUrl: `http://127.0.0.1:${server.address().port}/`, http: 'private' }, secrets: {} }
    assert.deepEqual(await run('memoryRecall', { text: 'what do I drink?', context: own }), { title: '1 memory', text: '- likes coffee' })
    await run('memoryRemember', { text: 'I drink coffee', context: { ...own, secrets: { apiKey: 'own-key' } } })
    assert.deepEqual(asked.map(({ path, authorization }) => ({ path, authorization })), [
      { path: '/v1/default/banks/antumi/memories/recall', authorization: undefined },
      { path: '/v1/default/banks/antumi/memories', authorization: 'Bearer own-key' }
    ])
    assert.equal(asked[0].body.query, 'what do I drink?')
    assert.equal(asked[1].body.items[0].content, 'I drink coffee')
  } finally {
    server.close()
  }
  console.log('ZIP structure, market scan (clean), standalone handshake, recall, remember and tools verified, on the cloud and self-hosted.')
} finally {
  await rm(directory, { recursive: true, force: true })
}
