import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { discover, newestRelease, publish } from './discover.mjs'
import { validateIndex } from './index.mjs'
import { RULE_SET } from './scan.mjs'
import { entryFor, fakeGitHub, release, versionOf } from './market-fixtures.mjs'

const v1 = versionOf('1.0.0')
const listed = (extra) => ({ version: 1, plugins: [entryFor(v1, 'v1.0.0', extra)], flagged: [] })
const quiet = () => {}

test('picks the newest stable release under the tag prefix', () => {
  const entry = { ...entryFor(v1, 'demo-v1.0.0'), tagPrefix: 'demo-v' }
  const releases = [
    release('demo-v1.1.0', '1.1.0'),
    release('demo-v1.2.0', '1.2.0', { draft: true }),
    release('demo-v1.3.0', '1.3.0', { prerelease: true }),
    release('demo-v1.4.0-beta.1', '1.4.0-beta.1'),
    release('other-v9.0.0', '9.0.0'),
    release('demo-v1.10.0', '1.10.0'),
    release('demo-v2.0.0', '2.0.0', { assets: [{ name: 'other-2.0.0.zip' }] })
  ]
  assert.deepEqual(newestRelease(entry, releases), { tag: 'demo-v1.10.0', version: '1.10.0', asset: 'demo-1.10.0.zip' })
  assert.equal(newestRelease({ ...entry, tagPrefix: 'none-v' }, releases), undefined)
  assert.equal(newestRelease(entryFor(v1, 'v1.0.0'), [release('v1.1.0', '1.1.0')]).tag, 'v1.1.0')
})

test('a clean newer version with the same access updates the entry', async () => {
  const v2 = versionOf('1.1.0', { files: { 'main.mjs': 'const r = await fetch("https://api.acme.dev/v2")\n' } })
  const { fetchImpl } = fakeGitHub({ releases: [release('v1.1.0', '1.1.0'), release('v1.0.0', '1.0.0')], assets: { 'v1.0.0': v1, 'v1.1.0': v2 } })
  const result = await discover({ index: listed(), fetchImpl, today: '2026-12-12', log: quiet })
  assert.equal(result.auto.length, 1)
  assert.deepEqual(result.review, [])
  const { next } = result.auto[0]
  assert.equal(next.version, '1.1.0')
  assert.equal(next.tag, 'v1.1.0')
  assert.equal(next.asset, 'demo-1.1.0.zip')
  assert.equal(next.scanned.at, '2026-12-12')
  assert.equal(next.scanned.rules, RULE_SET)
  assert.deepEqual(validateIndex({ version: 1, plugins: [next], flagged: [] }), [])
})

test('a newer version brings its systems into the entry, or drops them', async () => {
  const next = async (entry, manifest) => {
    const v2 = versionOf('1.1.0', { manifest })
    const { fetchImpl } = fakeGitHub({ releases: [release('v1.1.0', '1.1.0')], assets: { 'v1.0.0': v1, 'v1.1.0': v2 } })
    const index = listed()
    Object.assign(index.plugins[0], entry)
    return (await discover({ index, fetchImpl, log: quiet })).auto[0].next
  }
  assert.deepEqual((await next({}, { platforms: ['windows'] })).platforms, ['windows'])
  assert.equal('platforms' in JSON.parse(JSON.stringify(await next({ platforms: ['windows'] }, {}))), false)
})

test('widened access, a blocked scan or a mismatched manifest goes to a pull request', async () => {
  const cases = {
    widened: versionOf('1.1.0', { manifest: { access: { antumi: [{ scope: 'tasks:write' }], network: ['https://api.acme.dev'] } } }),
    blocked: versionOf('1.1.0', { files: { 'main.mjs': 'eval(x)' } }),
    wrongVersion: versionOf('1.0.5')
  }
  for (const [name, v2] of Object.entries(cases)) {
    const { fetchImpl } = fakeGitHub({ releases: [release('v1.1.0', '1.1.0')], assets: { 'v1.0.0': v1, 'v1.1.0': v2 } })
    const result = await discover({ index: listed(), fetchImpl, log: quiet })
    assert.equal(result.auto.length, 0, name)
    assert.equal(result.review.length, 1, name)
    assert.match(result.review[0].markdown, /^## Scan: acme\.demo/, name)
  }
})

test('nothing newer, a replaced listed asset and a broken package are left alone', async () => {
  const same = fakeGitHub({ releases: [release('v1.0.0', '1.0.0')], assets: { 'v1.0.0': v1 } })
  assert.deepEqual(await discover({ index: listed(), fetchImpl: same.fetchImpl, log: quiet }), { auto: [], review: [], failed: [] })
  assert.ok(!same.calls.some((c) => c.includes('/download/')))
  const v2 = versionOf('1.1.0')
  const replaced = fakeGitHub({ releases: [release('v1.1.0', '1.1.0')], assets: { 'v1.0.0': versionOf('1.0.0', { files: { 'main.mjs': 'x' } }), 'v1.1.0': v2 } })
  const a = await discover({ index: listed(), fetchImpl: replaced.fetchImpl, log: quiet })
  assert.match(a.failed[0].error, /no longer matches/)
  const broken = fakeGitHub({ releases: [release('v1.1.0', '1.1.0')], assets: { 'v1.0.0': v1, 'v1.1.0': new Uint8Array(20) } })
  assert.match((await discover({ index: listed(), fetchImpl: broken.fetchImpl, log: quiet })).failed[0].error, /ZIP/)
  const down = async () => new Response('x', { status: 500 })
  assert.match((await discover({ index: listed(), fetchImpl: down, log: quiet })).failed[0].error, /status 500/)
})

test('publishing commits clean updates to the default branch and opens pull requests for the rest', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'market-publish-'))
  process.env.RUNNER_TEMP = dir
  const file = path.join(dir, 'plugins.json')
  const index = listed()
  const next = { ...index.plugins[0], version: '1.1.0', tag: 'v1.1.0', asset: 'demo-1.1.0.zip', sha256: 'b'.repeat(64) }
  const item = { entry: index.plugins[0], next, markdown: '## Scan: report' }
  const commands = []
  let existing = '0'
  const run = async (command, args) => {
    commands.push([command, ...args].join(' '))
    if (command === 'gh' && args[1] === 'list') return existing
    if (command === 'git' && args[0] === 'rev-parse') return 'abc123\n'
    return ''
  }
  await publish({ auto: [], review: [item], failed: [] }, { index, run, branch: 'main', file })
  assert.deepEqual(commands.filter((c) => !c.startsWith('gh pr list')), [
    'git rev-parse HEAD', 'git switch --detach abc123', 'git switch -c market/acme.demo-1.1.0', 'git add market/plugins.json',
    'git commit -m chore(market): list acme.demo 1.1.0', 'git push origin market/acme.demo-1.1.0',
    `gh pr create --base main --head market/acme.demo-1.1.0 --title Update acme.demo to 1.1.0 --body-file ${dir}/market-pr-body.md`, 'git switch --detach abc123'
  ])
  assert.equal(await readFile(`${dir}/market-pr-body.md`, 'utf8'), '## Scan: report')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).plugins[0].version, '1.1.0')

  commands.length = 0
  await publish({ auto: [item], review: [], failed: [] }, { index, run, branch: 'main', file })
  assert.deepEqual(commands.slice(-3), ['git add market/plugins.json', 'git commit -m chore(market): list acme.demo 1.1.0 -m Scanned clean, access unchanged.', 'git push origin HEAD:main'])

  // A pull request that was opened or closed before is not opened again.
  commands.length = 0
  existing = '1'
  await publish({ auto: [], review: [item], failed: [] }, { index, run, branch: 'main', file, log: quiet })
  assert.ok(!commands.some((c) => c.startsWith('git commit') || c.startsWith('gh pr create')))
  await writeFile(file, '')
})
