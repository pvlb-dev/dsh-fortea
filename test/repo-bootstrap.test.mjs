import assert from 'node:assert/strict'
import test from 'node:test'

import { applyBootstrap, planBootstrap } from '../lib/repo-bootstrap.js'
import { formatToolResult } from '../lib/handlers/formatters.js'

const text = (value) => formatToolResult('fortea_repo_bootstrap', value)[0].text

test('a dry run names the organisation namespace (#92)', () => {
  const plan = planBootstrap({ name: 'knowledge', owner: 'agentic' })
  assert.equal(plan.ok, true)
  assert.equal(plan.data.owner, 'agentic')
  assert.equal(plan.data.fullName, 'agentic/knowledge')
  const out = text(plan)
  assert.match(out, /agentic\/knowledge/)
  assert.match(out, /dry-run/)
  assert.doesNotMatch(out, /Unrecognised response/)
})

test('a dry run without an owner says it targets the authenticated user (#92)', () => {
  const plan = planBootstrap({ name: 'knowledge' })
  assert.equal(plan.ok, true)
  assert.equal(plan.data.owner, null)
  assert.equal(plan.data.fullName, '<authenticated user>/knowledge')
})

test('apply creates under an organisation when owner is given (#92)', async () => {
  const calls = []
  const client = {
    createRepo: (body) => { calls.push(['user', body]); return { ok: true, data: { name: body.name, owner: { login: 'dsh' } } } },
    createOrgRepo: (org, body) => { calls.push(['org', org, body]); return { ok: true, data: { name: body.name, owner: { login: org } } } },
    createFile: async () => ({ ok: true }),
  }
  const applied = await applyBootstrap({ name: 'knowledge', owner: 'agentic', apply: true }, { client })
  assert.equal(applied.ok, true)
  assert.equal(applied.data.owner, 'agentic')
  assert.equal(applied.data.fullName, 'agentic/knowledge')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'org')
  assert.equal(calls[0][1], 'agentic')
})

test('apply without an owner keeps creating under the authenticated user (#92)', async () => {
  const calls = []
  const client = {
    createRepo: (body) => { calls.push(['user', body]); return { ok: true, data: { name: body.name, owner: { login: 'dsh' } } } },
    createOrgRepo: () => { throw new Error('must not call the organisation endpoint') },
    createFile: async () => ({ ok: true }),
  }
  const applied = await applyBootstrap({ name: 'knowledge', apply: true }, { client })
  assert.equal(applied.ok, true)
  assert.equal(calls[0][0], 'user')
  assert.equal(applied.data.owner, 'dsh')
  assert.equal(applied.data.fullName, 'dsh/knowledge')
})
