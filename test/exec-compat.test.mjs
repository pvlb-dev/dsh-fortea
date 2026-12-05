import assert from 'node:assert/strict'
import test from 'node:test'

import { runExecCompat } from '../lib/exec-compat.js'
import { fetchCommitGraph } from '../lib/graph.js'
import { analyzeGitContributors } from '../lib/reviewer-matcher.js'

const callbackExecutor = (stdout = 'out\n', stderr = '') =>
  // arity 4 on purpose: the callback API shape
  function execCallback(_cmd, _args, _opts, cb) { cb(null, stdout, stderr) }

const promiseExecutor = (stdout = 'out\n') =>
  async function execPromise(_cmd, _args, _opts) { return { stdout, stderr: '' } }

test('runExecCompat accepts the callback shape', async () => {
  const res = await runExecCompat(callbackExecutor(), 'git', ['log'], {})
  assert.deepEqual(res, { stdout: 'out\n', stderr: '' })
})

test('runExecCompat accepts the promise shape', async () => {
  const res = await runExecCompat(promiseExecutor(), 'git', ['log'], {})
  assert.deepEqual(res, { stdout: 'out\n', stderr: '' })
})

test('runExecCompat accepts a hybrid: callback arity, promise return', async () => {
  const hybrid = (cmd, args, opts, cb) => Promise.resolve({ stdout: 'hybrid', stderr: '' })
  const res = await runExecCompat(hybrid, 'git', ['log'], {})
  assert.equal(res.stdout, 'hybrid')
})

test('runExecCompat normalizes a synchronous return', async () => {
  const res = await runExecCompat((_c, _a, _o) => 'plain', 'git', ['log'], {})
  assert.deepEqual(res, { stdout: 'plain', stderr: '' })
})

test('runExecCompat rejects with stdout/stderr attached', async () => {
  const failing = (_cmd, _args, _opts, cb) => cb(Object.assign(new Error('boom'), { code: 1 }), 'partial', 'fatal: nope')
  await assert.rejects(
    () => runExecCompat(failing, 'git', ['log'], {}),
    (err) => {
      assert.equal(err.message, 'boom')
      assert.equal(err.stdout, 'partial')
      assert.equal(err.stderr, 'fatal: nope')
      return true
    },
  )
})

test('runExecCompat throws a TypeError without an executor', async () => {
  await assert.rejects(() => runExecCompat(null, 'git', [], {}), TypeError)
})

// #86 — the silence: a promise-only executor used to leave the promise pending
// forever because the call site waited for a callback that never comes.
const withDeadline = (promise, ms = 1500) => Promise.race([
  promise.then((value) => ({ value })),
  new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), ms)),
])

test('fetchCommitGraph settles with a promise-only executor (#86)', async () => {
  const raced = await withDeadline(fetchCommitGraph({ cwd: process.cwd(), execFile: promiseExecutor('') }))
  assert.equal(raced.timeout, undefined, 'fetchCommitGraph must not hang')
  assert.equal(raced.value.ok, true)
  assert.deepEqual(raced.value.data.commits, [])
})

test('analyzeGitContributors settles with a promise-only executor (#86)', async () => {
  const raced = await withDeadline(analyzeGitContributors(['README.md'], process.cwd(), promiseExecutor('dsh\ndsh\n')))
  assert.equal(raced.timeout, undefined, 'analyzeGitContributors must not hang')
  assert.equal(raced.value[0].user, 'dsh')
  assert.equal(raced.value[0].commits, 2)
})

test('fetchCommitGraph still works with the callback executor', async () => {
  const res = await fetchCommitGraph({ cwd: process.cwd(), execFile: callbackExecutor('') })
  assert.equal(res.ok, true)
})
