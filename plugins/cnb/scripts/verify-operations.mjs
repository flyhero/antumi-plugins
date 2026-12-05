import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const source = 'cnb'
const main = fileURLToPath(new URL('../dist/plugin/main.mjs', import.meta.url))
let state = 'open'
const notes = [{ id: 'first', body: 'Initial comment', created_at: '2026-12-05T00:00:00Z', author: { username: 'alice' } }]
const writes = []
const errors = []
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.headers.authorization, 'Bearer local-process-test-token')
    const url = new URL(request.url, 'http://local.test')
    const row = { number: '1', title: 'Local process test', state, body: '**Original Markdown**', author: { username: 'reporter' }, assignees: [{ username: 'alice' }] }
    let result
    if (request.method === 'GET' && url.pathname === '/api/user') result = { username: 'alice' }
    else if (request.method === 'GET' && url.pathname === '/api/g/r/-/issues') result = [row]
    else if (request.method === 'GET' && url.pathname === '/api/g/r/-/issues/1') result = row
    else if (request.method === 'GET' && url.pathname === '/api/g/r/-/issues/1/comments') result = [...notes].reverse()
    else if (request.method === 'PATCH' && url.pathname === '/api/g/r/-/issues/1') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      assert.equal(body.state_reason, body.state === 'closed' ? 'completed' : 'reopened')
      state = body.state
      writes.push({ method: request.method, body })
      result = { ...row, state }
    } else if (request.method === 'POST' && url.pathname === '/api/g/r/-/issues/1/comments') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      writes.push({ method: request.method, body })
      const note = { id: 'posted', body: body.body, created_at: '2026-12-05T00:00:01Z', author: { username: 'alice' } }
      notes.push(note)
      result = note
      response.statusCode = 201
    } else throw new Error(`Unexpected local API operation: ${request.method} ${url.pathname}`)
    response.setHeader('Content-Type', 'application/vnd.cnb.api+json')
    response.end(JSON.stringify(result))
  } catch (error) {
    errors.push(error)
    response.writeHead(500).end('{}')
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
assert.equal(typeof address, 'object')
const baseUrl = `http://127.0.0.1:${address.port}`
const settings = { baseUrl, apiBaseUrl: `${baseUrl}/api`, repository: 'g/r', scope: 'all' }
const credential = { kind: 'token', payload: { token: 'local-process-test-token', baseUrl, apiBaseUrl: settings.apiBaseUrl } }
async function operation(method, params, failure = false) {
  const child = spawn(process.execPath, [main], { env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] })
  const closed = once(child, 'close')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (value) => { stderr += value })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const timer = setTimeout(() => child.kill(), 10_000)
  async function call(id, method, params) {
    child.stdin.write(JSON.stringify({ type: 'call', id, method, params }) + '\n')
    const line = await lines.next()
    assert.equal(line.done, false, stderr)
    const reply = JSON.parse(line.value)
    assert.equal(reply.id, id)
    return reply
  }
  try {
    const hello = await call('hello', 'handshake', { protocolVersion: 1 })
    assert.equal(hello.type, 'result')
    assert.deepEqual(hello.result.sources, [source])
    const reply = await call('operation', method, { source, settings, credential, ...params })
    assert.equal(reply.type, failure ? 'error' : 'result', JSON.stringify(reply))
    child.stdin.end()
    const [code] = await closed
    assert.equal(code, 0, stderr)
    assert.equal(stderr, '')
    return failure ? reply.error : reply.result
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null) child.kill()
  }
}
try {
  const listed = await operation('list', {})
  assert.equal(listed[0].url, `${baseUrl}/g/r/-/issues/1`)
  const fetched = await operation('fetch', { key: 'g/r#1' })
  assert.ok(fetched.markdown.includes('**Original Markdown**'))
  assert.equal(fetched.commentState.comments[0].authorId, 'alice')
  const moves = await operation('transitions', { key: 'g/r#1' })
  assert.equal(moves.viewer.id, 'alice')
  assert.equal(moves.options[0].id, 'closed')
  assert.equal((await operation('transition', { key: 'g/r#1', id: 'closed' })).statusCategory, 'done')
  assert.equal((await operation('transition', { key: 'g/r#1', id: 'open' })).statusCategory, 'todo')
  const created = await operation('comment', { key: 'g/r#1', markdown: '**Done**', writeId: '53ed9439-143a-4b45-93bb-e679c6b752f8', mentions: [{ id: 'bob', name: 'Bob' }] })
  assert.equal(created.id, 'posted')
  const updates = await operation('comments', { key: 'g/r#1', checkpoint: fetched.commentState.checkpoint, continuation: null })
  assert.deepEqual(updates.comments.map((comment) => comment.id), ['posted'])
  assert.equal(updates.comments[0].authorId, 'alice')
  assert.equal(updates.comments[0].markdown, '@bob\n\n**Done**')
  const wrongSite = await operation('list', { credential: { kind: 'token', payload: { token: 'must-not-send-to-local-api' } } }, true)
  assert.equal(wrongSite.code, 'not-configured')
  assert.equal(writes.length, 3)
  assert.deepEqual(errors, [])
  console.log('Bundled plugin operations verified over real JSON-lines and local HTTP: custom site, list, snapshot, comment sync, close/reopen, mentions and credential binding.')
} finally {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}
