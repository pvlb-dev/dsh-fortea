import assert from 'node:assert/strict'
import test from 'node:test'

import { GiteaClient } from '../lib/gitea-client.js'
import { handleRepoTool } from '../lib/handlers/repos.js'
import { TOOL_DEFS } from '../lib/tool-defs.js'

const WHITELIST = [
  'description',
  'private',
  'default_branch',
  'archived',
  'has_issues',
  'has_wiki',
  'has_pull_requests',
]

function mockResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return String(name).toLowerCase() === 'content-type' ? 'application/json' : null
      },
    },
    async text() {
      return body === undefined ? '' : JSON.stringify(body)
    },
  }
}

function makeClient(handler) {
  return new GiteaClient({
    baseUrl: 'https://git.example',
    token: 'test-token',
    fetchImpl: async (url, init) => handler(String(url), init),
    retries: 0,
    retryDelayMs: 0,
    cacheTtlMs: 0,
  })
}

function makeCtx(overrides = {}) {
  const calls = { patch: [], get: [] }
  const client = {
    async updateRepo(owner, repo, body) {
      calls.patch.push({ owner, repo, body })
      return { ok: true, data: { name: repo, full_name: `${owner}/${repo}`, ...body } }
    },
    async getRepo(owner, repo) {
      calls.get.push({ owner, repo })
      return {
        ok: true,
        data: {
          name: repo,
          full_name: `${owner}/${repo}`,
          description: 'Updated description',
          private: true,
          default_branch: 'main',
          archived: false,
          has_issues: true,
          has_wiki: true,
          has_pull_requests: true,
        },
      }
    },
    ...overrides,
  }
  return { calls, ctx: { client, owner: 'acme', repo: 'docs' } }
}

// #94 — the operation exists with a small, explicit writable surface.
test('fortea_repo_update declares the writable settings and nothing else (#94)', () => {
  const def = TOOL_DEFS.find((d) => d.name === 'fortea_repo_update')
  assert.ok(def, 'fortea_repo_update is a tool')
  for (const field of WHITELIST) {
    assert.ok(def.parameters[field], `declares ${field}`)
  }
  assert.equal(def.parameters.confirm.type, 'boolean')
  assert.match(def.parameters.confirm.description, /Must be true/)
  assert.ok(def.parameters.owner)
  assert.ok(def.parameters.repo)
  // `instance` is injected by tool-defs/index.js for every operation.
  const allowed = new Set([...WHITELIST, 'confirm', 'owner', 'repo', 'instance'])
  for (const key of Object.keys(def.parameters)) {
    assert.ok(allowed.has(key), `unexpected parameter "${key}"`)
  }
  assert.ok(def.description.length <= 200, `description is ${def.description.length} chars`)
})

test('updating repository settings requires confirm: true (#94)', async () => {
  const { calls, ctx } = makeCtx()
  for (const args of [{ description: 'x' }, { description: 'x', confirm: false }]) {
    const res = await handleRepoTool('fortea_repo_update', args, {}, ctx)
    assert.equal(res.ok, false)
    assert.match(res.error, /confirm: true/)
  }
  assert.equal(calls.patch.length, 0, 'the client is not called without the gate')
  assert.equal(calls.get.length, 0)
})

test('the PATCH body carries whitelisted fields only (#94)', async () => {
  const { calls, ctx } = makeCtx()
  const res = await handleRepoTool('fortea_repo_update', {
    description: 'Docs for the team',
    private: false,
    default_branch: 'trunk',
    archived: false,
    has_issues: true,
    has_wiki: false,
    has_pull_requests: true,
    // Unknown arguments must never reach the client.
    name: 'renamed',
    website: 'https://example.test',
    internal: true,
    token: 'secret',
    confirm: true,
  }, {}, ctx)
  assert.equal(res.ok, true)
  assert.equal(calls.patch.length, 1)
  const { body } = calls.patch[0]
  assert.deepEqual(body, {
    description: 'Docs for the team',
    private: false,
    default_branch: 'trunk',
    archived: false,
    has_issues: true,
    has_wiki: false,
    has_pull_requests: true,
  })
  assert.deepEqual(Object.keys(body).sort(), [...WHITELIST].sort())
  assert.equal(body.name, undefined)
  assert.equal(body.website, undefined)
})

test('a partial update sends only the supplied settings (#94)', async () => {
  const { calls, ctx } = makeCtx()
  const res = await handleRepoTool('fortea_repo_update', { archived: true, confirm: true }, {}, ctx)
  assert.equal(res.ok, true)
  assert.deepEqual(calls.patch[0].body, { archived: true })
})

test('an update with no writable field is refused before the client (#94)', async () => {
  const { calls, ctx } = makeCtx()
  const res = await handleRepoTool('fortea_repo_update', { confirm: true, name: 'renamed' }, {}, ctx)
  assert.equal(res.ok, false)
  assert.match(res.error, /Nothing to update/)
  assert.equal(calls.patch.length, 0)
})

test('the update returns the repository as it now reads (#94)', async () => {
  const { calls, ctx } = makeCtx()
  const res = await handleRepoTool('fortea_repo_update', { description: 'Updated description', confirm: true }, {}, ctx)
  assert.equal(res.ok, true)
  assert.deepEqual(calls.get, [{ owner: 'acme', repo: 'docs' }], 'the read-back is a fresh GET')
  assert.equal(res.data.full_name, 'acme/docs')
  assert.equal(res.data.description, 'Updated description')
  assert.equal(res.data.default_branch, 'main')
  assert.equal(res.data.archived, false)
  assert.equal(res.data.has_wiki, true)
  assert.equal(res.data.has_pull_requests, true)
})

test('a failed PATCH propagates the client error and skips the read-back (#94)', async () => {
  const calls = { patch: [], get: [] }
  const ctx = {
    client: {
      async updateRepo(_owner, _repo, body) {
        calls.patch.push(body)
        return { ok: false, status: 422, error: 'description is too long' }
      },
      async getRepo() {
        calls.get.push(true)
        return { ok: true, data: {} }
      },
    },
    owner: 'acme',
    repo: 'docs',
  }
  const res = await handleRepoTool('fortea_repo_update', { description: 'x', confirm: true }, {}, ctx)
  assert.equal(res.ok, false)
  assert.match(res.error, /description is too long/)
  assert.equal(calls.patch.length, 1)
  assert.equal(calls.get.length, 0, 'no read-back after a failed PATCH')
})

test('updateRepo sends PATCH /repos/{owner}/{repo} with the body (#94)', async () => {
  const seen = []
  const client = makeClient((url, init) => {
    seen.push({ url, method: init.method, body: JSON.parse(init.body) })
    return mockResponse(200, { name: 'docs', description: 'x' })
  })
  const res = await client.updateRepo('acme', 'docs', { description: 'x' })
  assert.equal(res.ok, true)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].method, 'PATCH')
  assert.match(seen[0].url, /\/api\/v1\/repos\/acme\/docs$/)
  assert.deepEqual(seen[0].body, { description: 'x' })
})

test('updateRepo rejects an invalid owner or repo segment (#94)', async () => {
  let called = false
  const client = makeClient(() => {
    called = true
    return mockResponse(200, {})
  })
  const res = await client.updateRepo('acme/../x', 'docs', { description: 'x' })
  assert.equal(res.ok, false)
  assert.match(res.error, /invalid owner, repo, or number/)
  assert.equal(called, false)
})
