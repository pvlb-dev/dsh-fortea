import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { readBody, writeJson } from '../lib/routes.js'
import { handleHubRequest } from '../lib/routes-hub.js'
import { clearSessionGitDirs, isPinnedRepoDir, rememberSessionGitDir } from '../lib/session-git.js'

const routeOptions = () => ({ connection: { requestRejection: () => undefined } })

function fakeRes() {
  return {
    statusCode: 0,
    body: '',
    writeHead(code) { this.statusCode = code; return this },
    end(chunk) { if (chunk !== undefined) this.body += String(chunk) },
  }
}

/** A POST request whose body is written up front and already finished. */
function endedPost(bodyText) {
  const req = new PassThrough()
  req.method = 'POST'
  req.headers = { 'content-type': 'application/json' }
  req.socket = { remoteAddress: '127.0.0.1' }
  if (bodyText !== undefined) req.write(bodyText)
  req.end()
  // Wait one macrotask so 'end' has fired before the handler is called.
  return new Promise((resolve) => setTimeout(() => resolve(req), 5))
}

const deps = (overrides = {}) => ({
  cfg: { baseUrl: 'https://git.example', tokenEnv: 'GITEA_TOKEN' },
  options: { client: { fake: true } },
  ctx: {},
  execFile: async () => ({ stdout: '', stderr: '' }),
  readBody,
  writeJson,
  routeOptions,
  GiteaClient: class {},
  resolveToken: async () => 'token',
  ...overrides,
})

const withDeadline = (promise, ms = 1000) => Promise.race([
  promise.then((value) => ({ value })),
  new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), ms)),
])

test('readBody resolves an already-ended stream instead of hanging (#83)', async () => {
  const req = { readableEnded: true, on() { throw new Error('must not subscribe') } }
  const buf = await readBody(req)
  assert.equal(buf.length, 0)
})

test('readBody still reads a live stream', async () => {
  const req = new PassThrough()
  const pending = readBody(req)
  req.write('{"a":1}')
  req.end()
  assert.equal((await pending).toString(), '{"a":1}')
})

test('POST /hub settles when the body arrived before the handler (#83)', async () => {
  const req = await endedPost('{"action":"commit"}')
  const res = fakeRes()
  const raced = await withDeadline(handleHubRequest(req, res, deps({
    // A slow credential store makes the old code miss the stream's 'end'.
    resolveToken: async () => { await new Promise((r) => setTimeout(r, 40)); return 'token' },
  })))
  assert.equal(raced.timeout, undefined, 'the hub must answer, not hang')
  assert.ok(res.statusCode > 0, 'the hub wrote a status')
  assert.doesNotThrow(() => JSON.parse(res.body), `not JSON: ${res.body}`)
})

test('POST /hub rejects a cwd outside the session-pinned directories (#84)', async () => {
  clearSessionGitDirs()
  const req = await endedPost('{"action":"commit","cwd":"/etc","message":"x"}')
  const res = fakeRes()
  await handleHubRequest(req, res, deps())
  assert.equal(res.statusCode, 403)
  assert.match(res.body, /untrusted_cwd|session-pinned/)
})

test('POST /hub accepts a cwd inside a pinned repository (#84)', async () => {
  clearSessionGitDirs()
  rememberSessionGitDir('session-test', '/tmp/pinned-demo')
  const req = await endedPost('{"action":"commit","cwd":"/tmp/pinned-demo","message":"x"}')
  const res = fakeRes()
  await handleHubRequest(req, res, deps())
  assert.notEqual(res.statusCode, 403, res.body)
})

test('isPinnedRepoDir only accepts the pinned root and what is inside it (#84)', () => {
  clearSessionGitDirs()
  rememberSessionGitDir('s1', '/tmp/pinned-repo')
  assert.equal(isPinnedRepoDir('/tmp/pinned-repo'), true)
  assert.equal(isPinnedRepoDir('/tmp/pinned-repo/sub'), true)
  assert.equal(isPinnedRepoDir('/tmp/pinned-repo-evil'), false)
  assert.equal(isPinnedRepoDir('/tmp'), false)
  assert.equal(isPinnedRepoDir(''), false)
  assert.equal(isPinnedRepoDir('/etc'), false)
})
