import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { enrichChip } from '../lib/chip-pr-ci.js'
import { chipCacheKey, chipScopeKey, clearChipCache, getChipEnrichment } from '../lib/chip-cache.js'
import { getMirrorSyncStatus } from '../lib/mirror-dashboard.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const clientSrc = readFileSync(join(root, 'lib/client.js'), 'utf8')

function fakeClient({ repoResponse = { ok: true, data: {} }, pulls = [], runs = [], mirrors = [] } = {}) {
  const calls = { getRepo: 0, listPulls: 0, listActionsRuns: 0, listPushMirrors: 0 }
  const state = { repoResponse }
  return {
    calls,
    state,
    async getRepo() {
      calls.getRepo += 1
      return state.repoResponse
    },
    async listPulls() {
      calls.listPulls += 1
      return { ok: true, data: pulls }
    },
    async listActionsRuns() {
      calls.listActionsRuns += 1
      return { ok: true, data: { workflow_runs: runs } }
    },
    async listPushMirrors() {
      calls.listPushMirrors += 1
      return { ok: true, data: mirrors }
    },
  }
}

function keys(name) {
  const scopeKey = chipScopeKey({ baseUrl: 'https://git.pvlb.dev', token: 'test-token', owner: 'dsh', repo: name })
  return { scopeKey, cacheKey: chipCacheKey({ scopeKey, branch: 'main', headSha: 'abc123' }) }
}

test('#98: a 404 is probed once and the other endpoints are not called', async () => {
  clearChipCache()
  const client = fakeClient({ repoResponse: { ok: false, status: 404, error: 'not found' } })
  const { scopeKey, cacheKey } = keys('whaledroid')
  let now = 1_000_000
  const run = () => getChipEnrichment({
    scopeKey,
    cacheKey,
    now: () => now,
    loader: () => enrichChip({ branch: 'main', headSha: 'abc123', owner: 'dsh', repo: 'whaledroid' }, { client }),
  })

  const first = await run()
  assert.equal(first.skip, 'missing')
  assert.deepEqual(first.data, { prNumber: null, ciFailed: false, mirrorWarning: false, mirrorLag: 0 })
  assert.deepEqual(client.calls, { getRepo: 1, listPulls: 0, listActionsRuns: 0, listPushMirrors: 0 })

  const second = await run()
  assert.equal(second.skip, 'missing')
  assert.deepEqual(client.calls, { getRepo: 1, listPulls: 0, listActionsRuns: 0, listPushMirrors: 0 })

  now += 60 * 60 * 1000 + 1
  await run()
  assert.equal(client.calls.getRepo, 2)
  assert.equal(client.calls.listPulls, 0)
})

test('#98: a healthy repository is cached for five minutes and each endpoint is called once', async () => {
  clearChipCache()
  const client = fakeClient({
    repoResponse: { ok: true, data: { mirror: false } },
    pulls: [{ number: 7, head: { ref: 'refs/heads/main' } }],
    runs: [{ head_sha: 'abc123', status: 'failure' }],
    mirrors: [{ last_error: 'sync failed' }],
  })
  const { scopeKey, cacheKey } = keys('floppy-burd')
  let now = 2_000_000
  const run = () => getChipEnrichment({
    scopeKey,
    cacheKey,
    now: () => now,
    loader: () => enrichChip({ branch: 'main', headSha: 'abc123', owner: 'ml-lab', repo: 'floppy-burd' }, { client }),
  })

  const first = await run()
  assert.deepEqual(first.data, { prNumber: 7, ciFailed: true, mirrorWarning: true, mirrorLag: 0 })
  assert.deepEqual(client.calls, { getRepo: 1, listPulls: 1, listActionsRuns: 1, listPushMirrors: 1 })

  await run()
  assert.deepEqual(client.calls, { getRepo: 1, listPulls: 1, listActionsRuns: 1, listPushMirrors: 1 })

  now += 5 * 60 * 1000 + 1
  await run()
  assert.deepEqual(client.calls, { getRepo: 2, listPulls: 2, listActionsRuns: 2, listPushMirrors: 2 })
})

test('#98: concurrent callers share one in-flight enrichment', async () => {
  clearChipCache()
  let calls = 0
  let resolveLoader
  const { scopeKey, cacheKey } = keys('shared')
  const loader = () => {
    calls += 1
    return new Promise((resolve) => { resolveLoader = resolve })
  }
  const options = { scopeKey, cacheKey, loader, now: 3_000_000 }
  const first = getChipEnrichment(options)
  const second = getChipEnrichment(options)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1)
  resolveLoader({ ok: true, data: { prNumber: 1, ciFailed: false, mirrorWarning: false, mirrorLag: 0 } })
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual(a, b)
  assert.equal(calls, 1)
})

test('#98: an explicit refresh bypasses a negative entry', async () => {
  clearChipCache()
  const client = fakeClient({ repoResponse: { ok: false, status: 404 } })
  const { scopeKey, cacheKey } = keys('recovered')
  let now = 4_000_000
  const run = (refresh = false) => getChipEnrichment({
    scopeKey,
    cacheKey,
    refresh,
    now: () => now,
    loader: () => enrichChip({ branch: 'main', headSha: 'abc123', owner: 'o', repo: 'r' }, { client }),
  })

  await run()
  client.state.repoResponse = { ok: true, data: {} }
  const refreshed = await run(true)
  assert.equal(refreshed.skip, undefined)
  assert.equal(client.calls.getRepo, 2)
  assert.equal(client.calls.listPulls, 1)
  assert.equal(client.calls.listPushMirrors, 1)
})

test('#98: the mirror status reuses prefetched API responses', async () => {
  const calls = []
  const client = {
    async listPushMirrors() { calls.push('push_mirrors'); return { ok: true, data: [] } },
    async getRepo() { calls.push('repo'); return { ok: true, data: {} } },
  }
  const result = await getMirrorSyncStatus(
    { owner: 'o', repo: 'r', branch: 'main' },
    {
      client,
      prefetched: {
        repo: { ok: true, data: { mirror: true, original_url: 'https://example/r.git' } },
        pushMirrors: [{ last_error: 'sync failed' }],
      },
    },
  )
  assert.deepEqual(calls, [])
  assert.equal(result.data.pushMirrors.length, 1)
  assert.equal(result.data.status, 'error')
  assert.equal(result.data.pullMirror.isMirror, true)
})

test('#98: cache keys are token-hashed and owner/repo-case-insensitive', () => {
  const a = chipScopeKey({ baseUrl: 'https://git.pvlb.dev/', token: 'secret-token', owner: 'Ops', repo: 'Repo' })
  const b = chipScopeKey({ baseUrl: 'https://git.pvlb.dev', token: 'secret-token', owner: 'ops', repo: 'repo' })
  assert.equal(a, b)
  assert.equal(a.includes('secret-token'), false)
})

test('#98: only the drawer refresh asks the Host for a fresh lookup', () => {
  assert.match(clientSrc, /if \(force\) query\.push\('refresh=1'\)/)
  assert.match(clientSrc, /onRefresh\(\{ refresh: true \}\)/)
})
