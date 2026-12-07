import assert from 'node:assert/strict'
import test from 'node:test'

import { handleIssueTool } from '../lib/handlers/issues.js'

const REPO_LABELS = [
  { id: 39, name: 'type/bug', color: 'd73a4a' },
  { id: 40, name: 'priority/now', color: 'b60205' },
]

function makeIssue(overrides = {}) {
  return {
    number: 4,
    title: 'A bug',
    body: 'old body',
    state: 'open',
    labels: [REPO_LABELS[0]],
    milestone: null,
    ...overrides,
  }
}

function makeClient(overrides = {}) {
  const calls = []
  const client = {
    calls,
    async updateIssue(owner, repo, number, body) {
      calls.push({ op: 'updateIssue', owner, repo, number, body })
      const issue = makeIssue()
      if (body.title !== undefined) issue.title = body.title
      if (body.body !== undefined) issue.body = body.body
      if (body.state !== undefined) issue.state = body.state
      if ('milestone' in body) {
        issue.milestone = body.milestone > 0 ? { id: body.milestone, title: 'Sprint 4' } : null
      }
      return { ok: true, data: issue }
    },
    async setIssueLabels(owner, repo, number, ids) {
      calls.push({ op: 'setIssueLabels', owner, repo, number, ids })
      return {
        ok: true,
        data: ids.map((id) => REPO_LABELS.find((label) => label.id === id) || { id, name: `label-${id}` }),
      }
    },
    ...overrides,
  }
  return client
}

const ctx = (client) => ({ client, owner: 'dsh-plugins', repo: 'dsh-fortea' })
const update = (args, client = makeClient()) => handleIssueTool('fortea_issue_update', args, {}, ctx(client))

// #95 — a milestone could not be set on an existing issue without the raw API.
test('issue update sets the milestone in the PATCH body (#95)', async () => {
  const client = makeClient()
  const res = await update({ number: 4, milestone: 7 }, client)
  assert.equal(res.ok, true)
  const patch = client.calls.find((call) => call.op === 'updateIssue')
  assert.equal(patch.body.milestone, 7)
  assert.equal('labels' in patch.body, false)
  assert.equal(res.data.milestone.id, 7)
  assert.equal(client.calls.some((call) => call.op === 'setIssueLabels'), false)
})

// #95 — `EditIssueOption.Milestone` is a `*int64`; JSON null is a no-op, so
// clearing must send the integer 0 (and accept null as a friendly spelling).
test('issue update clears the milestone with 0 for null and 0 (#95)', async () => {
  for (const milestone of [null, 0]) {
    const client = makeClient()
    const res = await update({ number: 4, milestone }, client)
    assert.equal(res.ok, true)
    const body = client.calls.find((call) => call.op === 'updateIssue').body
    assert.equal('milestone' in body, true)
    assert.equal(body.milestone, 0)
  }
})

test('issue update omits the milestone key when it was not supplied (#95)', async () => {
  const client = makeClient()
  await update({ number: 4, title: 'Renamed' }, client)
  const body = client.calls.find((call) => call.op === 'updateIssue').body
  assert.equal('milestone' in body, false)
})

test('issue update replaces labels with the given numeric ids and reports them (#95)', async () => {
  const client = makeClient()
  const res = await update({ number: 4, labels: [39, 40] }, client)
  assert.equal(res.ok, true)
  const labelCall = client.calls.find((call) => call.op === 'setIssueLabels')
  assert.deepEqual(labelCall.ids, [39, 40])
  assert.equal(labelCall.number, 4)
  assert.deepEqual(res.data.labels.map((label) => label.id), [39, 40])
})

test('issue update leaves an unknown label id error untouched (#95)', async () => {
  const client = makeClient({
    async setIssueLabels(owner, repo, number, ids) {
      client.calls.push({ op: 'setIssueLabels', owner, repo, number, ids })
      return { ok: false, status: 422, error: 'label id 999 not found' }
    },
  })
  const res = await update({ number: 4, labels: [999] }, client)
  assert.equal(res.ok, false)
  assert.equal(res.error, 'label id 999 not found')
})

test('issue update keeps the existing title/body/state path unchanged (#95)', async () => {
  const client = makeClient()
  const res = await update({ number: 4, title: 'New', body: 'New body', state: 'closed' }, client)
  assert.equal(res.ok, true)
  const body = client.calls.find((call) => call.op === 'updateIssue').body
  assert.deepEqual(body, { title: 'New', body: 'New body', state: 'closed' })
  assert.equal(res.data.title, 'New')
  assert.equal(res.data.state, 'closed')
})

test('issue update rejects a non-array labels value before the PATCH (#95)', async () => {
  const client = makeClient()
  const res = await update({ number: 4, labels: 'type/bug' }, client)
  assert.equal(res.ok, false)
  assert.match(res.error, /labels must be an array/)
  assert.equal(client.calls.length, 0)
})
