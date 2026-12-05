import assert from 'node:assert/strict'
import test from 'node:test'

import { allowWebhookSource, shouldRecordWebhook } from '../lib/routes.js'

// #85 — the webhook endpoint is unauthenticated; a flood must not evict the
// replay ring, and rejected payloads must not enter it at all.

test('a source may send 60 webhooks a minute, not 61 (#85)', () => {
  const ip = '203.0.113.10'
  const now = 1_000_000
  for (let i = 0; i < 60; i += 1) {
    assert.equal(allowWebhookSource(ip, now + i), true, `request ${i + 1}`)
  }
  assert.equal(allowWebhookSource(ip, now + 60), false)
})

test('the window slides: an hour-old hit no longer counts (#85)', () => {
  const ip = '203.0.113.11'
  const t0 = 2_000_000
  for (let i = 0; i < 60; i += 1) allowWebhookSource(ip, t0)
  assert.equal(allowWebhookSource(ip, t0 + 1), false)
  assert.equal(allowWebhookSource(ip, t0 + 60_001), true)
})

test('sources are independent (#85)', () => {
  const now = 3_000_000
  for (let i = 0; i < 60; i += 1) allowWebhookSource('203.0.113.12', now)
  assert.equal(allowWebhookSource('203.0.113.12', now), false)
  assert.equal(allowWebhookSource('203.0.113.13', now), true)
})

test('a missing peer address counts as one source (#85)', () => {
  const now = 4_000_000
  for (let i = 0; i < 60; i += 1) allowWebhookSource(undefined, now)
  assert.equal(allowWebhookSource(undefined, now), false)
})

test('only a valid signature is recorded in the sandbox (#85)', () => {
  assert.equal(shouldRecordWebhook('valid'), true)
  for (const status of ['invalid', 'unsigned', 'unconfigured']) {
    assert.equal(shouldRecordWebhook(status), false, status)
  }
})
