import assert from 'node:assert/strict'
import test from 'node:test'

import { GiteaClient } from '../lib/gitea-client.js'
import { NO_REPO, RECORD_KEYS, wrap } from '../lib/handlers/common.js'
import { handleRepoTool } from '../lib/handlers/repos.js'
import { TOOL_DEFS } from '../lib/tool-defs.js'

// #93: get and list repository metadata. The REST endpoints existed all along;
// only the wrappers (and the record keys they slim to) were missing.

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

const repo = {
  id: 7,
  name: 'docs',
  full_name: 'acme/docs',
  private: true,
  default_branch: 'main',
  clone_url: 'https://git.example/acme/docs.git',
  description: 'Documentation',
  updated_at: '2026-12-01T10:00:00Z',
  owner: { login: 'acme' },
  html_url: 'https://git.example/acme/docs',
}

test('getRepo calls GET /repos/{owner}/{repo}', async () => {
  const seen = []
  const client = makeClient((url, init) => {
    seen.push({ url, method: init.method })
    return mockResponse(200, repo)
  })
  const res = await client.getRepo('acme', 'docs')
  assert.equal(res.ok, true)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].url, 'https://git.example/api/v1/repos/acme/docs')
  assert.equal(seen[0].method, 'GET')
  assert.equal(res.data.full_name, 'acme/docs')
})

test('listOrgRepos calls GET /orgs/{org}/repos with paging', async () => {
  const seen = []
  const client = makeClient((url, init) => {
    seen.push({ url, method: init.method })
    return mockResponse(200, [repo])
  })
  const res = await client.listOrgRepos('ml-lab', { limit: 5, page: 2 })
  assert.equal(res.ok, true)
  assert.equal(seen[0].url, 'https://git.example/api/v1/orgs/ml-lab/repos?limit=5&page=2')
  assert.equal(seen[0].method, 'GET')
})

test('listMyRepos calls GET /user/repos with paging', async () => {
  const seen = []
  const client = makeClient((url, init) => {
    seen.push({ url, method: init.method })
    return mockResponse(200, [repo])
  })
  const res = await client.listMyRepos({ limit: 10, page: 1 })
  assert.equal(res.ok, true)
  assert.equal(seen[0].url, 'https://git.example/api/v1/user/repos?limit=10&page=1')
  assert.equal(seen[0].method, 'GET')
})

test('repo metadata paths reject invalid segments without a request', async () => {
  let calls = 0
  const client = makeClient(() => {
    calls += 1
    return mockResponse(200, repo)
  })
  const bad = await client.getRepo('../etc', 'docs')
  assert.equal(bad.ok, false)
  assert.match(bad.error, /invalid owner, repo/)
  const badOrg = await client.listOrgRepos('bad/org')
  assert.equal(badOrg.ok, false)
  assert.equal(calls, 0)
})

test('wrap keeps the compact repository metadata fields (#93)', () => {
  const wrapped = wrap({ ok: true, data: repo })
  assert.equal(wrapped.ok, true)
  for (const key of ['full_name', 'private', 'default_branch', 'clone_url', 'description', 'updated_at']) {
    assert.ok(RECORD_KEYS.includes(key), `${key} survives slimRecord`)
    assert.ok(key in wrapped.data, `${key} is returned`)
  }
  assert.equal(wrapped.data.owner, undefined, 'records stay compact')
})

test('fortea_repo_get routes through getRepo and returns the compact record', async () => {
  const seen = []
  const client = {
    async getRepo(owner, name) {
      seen.push({ owner, name })
      return { ok: true, data: repo }
    },
  }
  const res = await handleRepoTool('fortea_repo_get', { owner: 'acme', repo: 'docs' }, {}, { client, owner: 'acme', repo: 'docs' })
  assert.deepEqual(seen, [{ owner: 'acme', name: 'docs' }])
  assert.equal(res.ok, true)
  assert.equal(res.data.full_name, 'acme/docs')
  assert.equal(res.data.private, true)
  assert.equal(res.data.default_branch, 'main')
  assert.equal(res.data.clone_url, 'https://git.example/acme/docs.git')
  assert.equal(res.data.description, 'Documentation')
  assert.equal(res.data.updated_at, '2026-12-01T10:00:00Z')
})

test('fortea_repo_list lists an organization when org is set', async () => {
  const seen = []
  const client = {
    async listOrgRepos(org, query) {
      seen.push({ kind: 'org', org, query })
      return { ok: true, data: [repo] }
    },
    async listMyRepos(query) {
      seen.push({ kind: 'user', query })
      return { ok: true, data: [] }
    },
  }
  const res = await handleRepoTool('fortea_repo_list', { org: 'ml-lab', limit: 5, page: 2 }, {}, { client })
  assert.equal(res.ok, true)
  assert.deepEqual(seen, [{ kind: 'org', org: 'ml-lab', query: { limit: 5, page: 2 } }])
  assert.equal(res.data[0].full_name, 'acme/docs')
})

test('fortea_repo_list falls back to the token user when org is omitted', async () => {
  const seen = []
  const client = {
    async listOrgRepos(org) {
      seen.push({ kind: 'org', org })
      return { ok: true, data: [] }
    },
    async listMyRepos(query) {
      seen.push({ kind: 'user', query })
      return { ok: true, data: [{ ...repo, private: false }] }
    },
  }
  const res = await handleRepoTool('fortea_repo_list', {}, {}, { client })
  assert.equal(res.ok, true)
  assert.deepEqual(seen, [{ kind: 'user', query: {} }])
  assert.equal(res.data[0].private, false)
  // A blank org must not reach the org endpoint.
  await handleRepoTool('fortea_repo_list', { org: '   ' }, {}, { client })
  assert.deepEqual(seen[1], { kind: 'user', query: {} })
})

test('the two metadata tools are declared with the expected parameters', () => {
  const get = TOOL_DEFS.find((def) => def.name === 'fortea_repo_get')
  assert.ok(get, 'fortea_repo_get is declared')
  assert.ok(get.parameters.owner, 'owner is exposed')
  assert.ok(get.parameters.repo, 'repo is exposed')
  assert.equal(get.parameters.org, undefined)

  const list = TOOL_DEFS.find((def) => def.name === 'fortea_repo_list')
  assert.ok(list, 'fortea_repo_list is declared')
  assert.ok(list.parameters.org, 'org is exposed')
  assert.ok(list.parameters.limit, 'limit is exposed')
  assert.ok(list.parameters.page, 'page is exposed')
  assert.equal(list.parameters.owner, undefined)

  // repo_get still resolves owner/repo from the session; repo_list must not require them.
  assert.equal(NO_REPO.has('fortea_repo_list'), true)
  assert.equal(NO_REPO.has('fortea_repo_get'), false)
})
