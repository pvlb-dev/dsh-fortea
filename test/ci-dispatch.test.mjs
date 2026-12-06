import assert from 'node:assert/strict'
import test from 'node:test'

import { handleReleaseTool } from '../lib/handlers/releases.js'

function makeClient() {
  const calls = []
  return {
    calls,
    async dispatchWorkflow(owner, repo, workflowId, opts) {
      calls.push({ owner, repo, workflowId, opts })
      // Gitea answers 204 with no body.
      return { ok: true, status: 204 }
    },
  }
}

const ctx = (client) => ({
  client,
  settings: { tokenEnv: 'GITEA_TOKEN' },
  remoteUrl: '',
  owner: 'dsh-plugins',
  repo: 'dsh-fortea',
})

const run = (client, args) => handleReleaseTool('fortea_ci', args, {}, ctx(client))

test('#98: fortea_ci dispatch requires confirm, workflow_id and ref', async () => {
  const client = makeClient()

  const noConfirm = await run(client, { action: 'dispatch', workflow_id: 'ci.yml', ref: 'master' })
  assert.equal(noConfirm.ok, false)
  assert.match(noConfirm.error, /confirm/)

  const noWorkflow = await run(client, { action: 'dispatch', ref: 'master', confirm: true })
  assert.equal(noWorkflow.ok, false)
  assert.match(noWorkflow.error, /workflow_id/)

  const noRef = await run(client, { action: 'dispatch', workflow_id: 'ci.yml', confirm: true })
  assert.equal(noRef.ok, false)
  assert.match(noRef.error, /ref/)

  assert.deepEqual(client.calls, [])
})

test('#98: fortea_ci dispatch posts the workflow, ref and inputs', async () => {
  const client = makeClient()
  const result = await run(client, {
    action: 'dispatch',
    workflow_id: 'ci.yml',
    ref: 'master',
    inputs: { job: 'train' },
    confirm: true,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.data, { dispatched: true, workflow_id: 'ci.yml', ref: 'master' })
  assert.deepEqual(client.calls, [{
    owner: 'dsh-plugins',
    repo: 'dsh-fortea',
    workflowId: 'ci.yml',
    opts: { ref: 'master', inputs: { job: 'train' } },
  }])
})

test('#98: fortea_ci dispatch surfaces an API error', async () => {
  const client = {
    async dispatchWorkflow() {
      return { ok: false, status: 404, error: 'workflow not found' }
    },
  }
  const result = await run(client, { action: 'dispatch', workflow_id: 'nope.yml', ref: 'master', confirm: true })
  assert.equal(result.ok, false)
  assert.match(result.error, /workflow not found/)
})
