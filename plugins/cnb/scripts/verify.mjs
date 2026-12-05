import assert from 'node:assert/strict'
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { unzipSync } from 'fflate'
import { PluginManifest } from '@antumi/plugin-sdk'

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const archive = await readFile(new URL(`../dist/${pkg.name}-${pkg.version}.zip`, import.meta.url))
const files = unzipSync(archive)
assert.deepEqual(Object.keys(files).sort(), ['main.mjs', 'manifest.json'])
const manifest = PluginManifest.parse(JSON.parse(Buffer.from(files['manifest.json']).toString('utf8')))
assert.equal(manifest.id, 'antumi.cnb')
assert.equal(manifest.version, pkg.version)
const source = manifest.contributes.sources[0]
assert.equal(source.id, 'cnb')
assert.equal(source.commentSync, 1)
assert.equal(source.writeback, 1)
assert.equal(source.commentMentions, 1)
assert.equal(source.writebackRules.start, false)
assert.equal(source.writebackRules.review, false)
assert.deepEqual(source.writebackRules.done.presets.map((preset) => preset.value), ['closed'])
assert.equal(source.writebackRules.done.custom, false)
const directory = await mkdtemp(path.join(tmpdir(), 'antumi-cnb-package-'))
try {
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(directory, name), bytes)
  for (const [method, params, expected] of [
    ['normalizeSettings', { source: 'cnb', settings: {} }, { baseUrl: 'https://cnb.cool', apiBaseUrl: '', repository: '', scope: 'assigned', state: 'open', labels: '', query: '' }],
    ['normalizeKey', { source: 'cnb', key: 'group/repo#123' }, 'group/repo#123'],
    ['envCredential', { source: 'cnb' }, { kind: 'token', payload: { token: 'package-smoke-test', baseUrl: 'https://cnb.cool', apiBaseUrl: 'https://api.cnb.cool' } }]
  ]) {
    const child = spawn(process.execPath, [path.join(directory, 'main.mjs')], {
      cwd: directory, env: { PATH: process.env.PATH, ANTUMI_CNB_TOKEN: 'package-smoke-test' }, stdio: ['pipe', 'pipe', 'pipe']
    })
    const closed = once(child, 'close')
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text })
    const timer = setTimeout(() => child.kill(), 5000)
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    async function call(id, method, params) {
      child.stdin.write(JSON.stringify({ type: 'call', id, method, params }) + '\n')
      const answer = await lines.next()
      assert.equal(answer.done, false, `Plugin exited before replying: ${stderr}`)
      const message = JSON.parse(answer.value)
      assert.equal(message.type, 'result')
      assert.equal(message.id, id)
      return message.result
    }
    try {
      const hello = await call('hello', 'handshake', { protocolVersion: 1 })
      assert.equal(hello.id, manifest.id)
      assert.deepEqual(hello.sources, ['cnb'])
      assert.deepEqual(await call('operation', method, params), expected)
      child.stdin.end()
      const [code] = await closed
      assert.equal(code, 0, stderr)
      assert.equal(stderr, '')
    } finally {
      clearTimeout(timer)
      if (child.exitCode === null) child.kill()
    }
  }
  console.log('ZIP structure, manifest, standalone process handshake and source operations verified.')
} finally {
  await rm(directory, { recursive: true, force: true })
}
