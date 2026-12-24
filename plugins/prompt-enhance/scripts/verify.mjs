import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { PluginManifest } from '@antumi/plugin-sdk'
import { unzipSync } from 'fflate'
import { scanPackage } from '../../../market/scan.mjs'

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const archive = await readFile(new URL(`../dist/${pkg.name}-${pkg.version}.zip`, import.meta.url))
const files = unzipSync(archive)
const manifest = PluginManifest.parse(JSON.parse(Buffer.from(files['manifest.json']).toString('utf8')))
assert.deepEqual(Object.keys(files).sort(), ['icon.svg', 'main.mjs', 'manifest.json'])
assert.equal(manifest.id, 'antumi.prompt-enhance')
assert.equal(manifest.version, pkg.version)
const report = scanPackage(archive)
assert.equal(report.verdict, 'clean', JSON.stringify(report.findings))

const directory = await mkdtemp(path.join(tmpdir(), 'antumi-prompt-enhance-package-'))
try {
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(directory, name), bytes)
  // Antumi starts one process per call: a handshake, then the operation, whose host calls it answers.
  const child = spawn(process.execPath, [path.join(directory, 'main.mjs')], { cwd: directory, env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] })
  const closed = once(child, 'close')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text })
  const timer = setTimeout(() => child.kill(), 10_000)
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const send = (message) => child.stdin.write(JSON.stringify(message) + '\n')
  const asked = []
  async function call(id, method, params) {
    send({ type: 'call', id, method, params })
    for (;;) {
      const line = await lines.next()
      assert.equal(line.done, false, `Plugin exited before replying: ${stderr}`)
      const message = JSON.parse(line.value)
      if (message.type === 'host') {
        asked.push(message.method)
        const result = message.method === 'model.ask'
          ? { text: '修复 ⟦1:a.ts⟧ 里的登录报错', truncated: false, model: 'small' }
          : { items: [{ id: 'i1', kind: 'user', at: 1, text: '登录报错', truncated: false, images: 0 }], before: null }
        send({ type: 'hostResult', id: message.id, result })
        continue
      }
      assert.equal(message.type, 'result', JSON.stringify(message))
      return message.result
    }
  }
  try {
    assert.equal((await call('hello', 'handshake', { protocolVersion: 1, features: ['host-api'], hostMethods: ['model.ask', 'conversations.items'] })).id, manifest.id)
    const context = { settings: { requirements: '' }, secrets: {}, locale: 'zh-CN', dataDir: directory }
    const args = { target: { kind: 'conversation', id: 'c1' }, draft: { text: '修一下 ⟦1:a.ts⟧', agents: [{ agent: 'claude' }] } }
    assert.deepEqual(await call('operation', 'command', { id: 'enhance', args, context }), { draft: '修复 ⟦1:a.ts⟧ 里的登录报错' })
    assert.deepEqual(asked, ['conversations.items', 'model.ask'])
    child.stdin.end()
    const [code] = await closed
    assert.equal(code, 0, stderr)
    assert.equal(stderr, '')
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null) child.kill()
  }
  console.log('ZIP structure, market scan (clean), standalone handshake and one rewrite verified.')
} finally {
  await rm(directory, { recursive: true, force: true })
}
