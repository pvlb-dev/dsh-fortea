import { wrap, pickQuery, asNumber, schedulerStore } from './common.js'

const REPO_TOOLS = new Set([
  'fortea_branches',
  'fortea_tags',
  'fortea_webhooks',
  'fortea_org',
  'fortea_wiki',
  'fortea_project_health',
  'fortea_triage_digest',
  'fortea_duty_report',
  'fortea_scheduled_checks',
  'fortea_repo_bootstrap',
  'fortea_repo_analytics',
  'fortea_mirror_public',
  'fortea_repo_search',
  'fortea_repo_get',
  'fortea_repo_list',
  'fortea_code_search',
  'fortea_repo_contents',
  'fortea_repo_commits',
  'fortea_repo_compare',
  'fortea_repo_update',
  'fortea_notifications',
  'fortea_notifications_mark_read',
  'fortea_user_search',
  'fortea_whoami',
  'fortea_flavor',
  'fortea_branch_protection_get',
  'fortea_branch_protection_set',
  'fortea_deploy_keys',
  'fortea_security_audit',
  'fortea_mirror_sync_status',
  'fortea_webhook_sandbox',
])

export function isRepoTool(name) {
  return REPO_TOOLS.has(name)
}

// #70: Forgejo returns a wiki page's body base64-encoded in `content_base64`.
// It was never "unavailable from the REST API": `wrap()` slims every API record
// to RECORD_KEYS, which drops both `content_base64` and `content`, so the body
// vanished between the client and the formatter. Decode from the raw response
// and attach the body to the slimmed result; cap it so a huge page cannot flood
// the tool output, and keep the byte size so the caller knows what was cut.
const WIKI_CONTENT_MAX = 20000

// #94: the repository PATCH accepts more than we expose. Build the body from
// this list only, so an unknown argument can never reach the client.
const REPO_WRITABLE_FIELDS = Object.freeze([
  'description',
  'private',
  'default_branch',
  'archived',
  'has_issues',
  'has_wiki',
  'has_pull_requests',
])

function withWikiBody(apiResult, wrapped) {
  const raw = apiResult?.ok ? apiResult.data : undefined
  const encoded = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.content_base64 : undefined
  if (wrapped?.ok !== true || typeof encoded !== 'string' || encoded.length === 0) return wrapped
  let content = ''
  try {
    content = Buffer.from(encoded, 'base64').toString('utf8')
  } catch {
    return wrapped
  }
  if (content.length === 0) return wrapped
  const contentBytes = Buffer.byteLength(content, 'utf8')
  const truncated = content.length > WIKI_CONTENT_MAX
  const base = wrapped.data && typeof wrapped.data === 'object' && !Array.isArray(wrapped.data) ? wrapped.data : {}
  return {
    ok: true,
    data: {
      ...base,
      content: truncated ? content.slice(0, WIKI_CONTENT_MAX) : content,
      contentBytes,
      truncated,
    },
  }
}

export async function handleRepoTool(name, args, deps, ctx) {
  const { client, owner, repo } = ctx

  if (name === 'fortea_whoami') {
    return wrap(await client.getUser())
  }

  if (name === 'fortea_flavor') {
    const { detectFlavor } = await import('../forgejo-detect.js')
    return detectFlavor({}, { client })
  }

  switch (name) {
    case 'fortea_branches': {
      const action = args.action || 'list'
      if (action === 'list') {
        return wrap(await client.listBranches(owner, repo, pickQuery(args, ['limit', 'page'])))
      }
      if (action === 'create') {
        const newBranch = args.new_branch_name || args.branch_name || args.name
        if (!newBranch) return { ok: false, error: 'branch_name (or new_branch_name) is required' }
        const oldRef = args.old_ref_name || args.ref || 'main'
        return wrap(await client.createBranch(owner, repo, { new_branch_name: newBranch, old_ref_name: oldRef }))
      }
      if (action === 'delete') {
        if (args.confirm !== true) return { ok: false, error: 'Deleting a branch requires confirm: true (boolean).' }
        return wrap(await client.deleteBranch(owner, repo, args.branch))
      }
      return { ok: false, error: `unknown action: ${action}` }
    }

    case 'fortea_tags': {
      const action = args.action || 'list'
      if (action === 'list') {
        return wrap(await client.listTags(owner, repo, pickQuery(args, ['limit', 'page'])))
      }
      if (action === 'create') {
        return wrap(await client.createTag(owner, repo, { tag_name: args.tag_name, target: args.target || 'main' }))
      }
      if (action === 'delete') {
        if (args.confirm !== true) return { ok: false, error: 'Deleting a tag requires confirm: true (boolean).' }
        return wrap(await client.deleteTag(owner, repo, args.tag))
      }
      return { ok: false, error: `unknown action: ${action}` }
    }

    case 'fortea_webhooks': {
      const action = args.action || 'list'
      if (action === 'list') {
        return wrap(await client.listWebhooks(owner, repo))
      }
      if (action === 'create') {
        // #21: Forgejo requires config.content_type for gitea webhooks.
        const contentType = String(args.content_type || 'json').toLowerCase()
        if (!['json', 'form', 'multipart'].includes(contentType)) {
          return { ok: false, error: 'content_type must be "json", "form", or "multipart".' }
        }
        if (!args.url) return { ok: false, error: 'url is required to create a webhook.' }
        return wrap(await client.createWebhook(owner, repo, {
          type: args.type || 'gitea',
          config: { url: args.url, content_type: contentType },
          events: args.events,
        }))
      }
      if (action === 'delete') {
        if (args.confirm !== true) return { ok: false, error: 'Deleting a webhook requires confirm: true (boolean).' }
        return wrap(await client.deleteWebhook(owner, repo, asNumber(args.hook_id)))
      }
      return { ok: false, error: `unknown action: ${action}` }
    }

    case 'fortea_org': {
      const action = args.action || 'list'
      if (action === 'list') {
        return wrap(await client.listUserOrgs())
      }
      // #80: these four actions need `org`. Without it the client's segment
      // guard answers "invalid owner, repo, or number", which names the wrong
      // fields and sends the caller hunting. Say which argument is missing.
      const ORG_REQUIRED = new Set(['repos', 'members', 'teams', 'create_repo'])
      const org = String(args.org ?? '').trim()
      if (ORG_REQUIRED.has(action) && !org) {
        return {
          ok: false,
          error: `invalid args for fortea_org: argument "org" is required for action "${action}". Call fortea_help { operation: "fortea_org" } for its schema.`,
        }
      }
      if (action === 'repos') {
        return wrap(await client.listOrgRepos(org, pickQuery(args, ['limit', 'page'])))
      }
      if (action === 'members') {
        return wrap(await client.listOrgMembers(org, pickQuery(args, ['limit', 'page'])))
      }
      if (action === 'teams') {
        return wrap(await client.listOrgTeams(org))
      }
      if (action === 'create_repo') {
        if (args.confirm !== true) {
          return {
            ok: true,
            data: {
              dryRun: true,
              action: 'create_repo',
              org: args.org,
              name: args.name,
              description: args.description,
              private: args.private !== false,
              note: 'Dry-run plan. To create organization repository, pass confirm: true.',
            },
          }
        }
        return wrap(await client.createOrgRepo(org, { name: args.name, description: args.description, private: args.private !== false }))
      }
      return { ok: false, error: `unknown action: ${action}` }
    }

    case 'fortea_wiki': {
      const action = args.action || 'list'
      if (action === 'list') {
        return wrap(await client.listWikiPages(owner, repo, pickQuery(args, ['limit', 'page'])))
      }
      if (action === 'get') {
        const raw = await client.getWikiPage(owner, repo, args.pageName)
        return withWikiBody(raw, wrap(raw))
      }
      if (action === 'create') {
        if (!args.title || !String(args.title).trim()) {
          return { ok: false, error: 'title is required to create a wiki page.' }
        }
        const res = wrap(await client.createWikiPage(owner, repo, {
          title: args.title,
          content: args.content,
          message: args.message,
        }))
        if (!res.ok) return res
        return { ok: true, data: { ...res.data, action: 'wiki_created' } }
      }
      if (action === 'update') {
        if (!args.pageName) return { ok: false, error: 'pageName is required to update a wiki page.' }
        if (args.content === undefined) return { ok: false, error: 'content is required to update a wiki page (it replaces the full page).' }
        // #55: Forgejo renames the page to "unnamed" when a PATCH carries no
        // title, so an update that does not intend to rename must send the
        // current title back. Read it first; fall back to the page name (a
        // failed read means the PATCH will fail anyway, e.g. 404).
        let title = args.title
        if (title === undefined || title === null || !String(title).trim()) {
          let existing = ''
          try {
            const current = typeof client.getWikiPage === 'function'
              ? await client.getWikiPage(owner, repo, args.pageName)
              : null
            existing = current?.ok ? String(current.data?.title || '').trim() : ''
          } catch { existing = '' }
          title = existing || String(args.pageName)
        }
        const res = wrap(await client.updateWikiPage(owner, repo, args.pageName, {
          title,
          content: args.content,
          message: args.message,
        }))
        if (!res.ok) return res
        return { ok: true, data: { ...res.data, action: 'wiki_updated' } }
      }
      if (action === 'delete') {
        if (args.confirm !== true) return { ok: false, error: 'Deleting a wiki page requires confirm: true (boolean).' }
        if (!args.pageName) return { ok: false, error: 'pageName is required to delete a wiki page.' }
        const res = await client.deleteWikiPage(owner, repo, args.pageName)
        if (!res?.ok) return wrap(res)
        return { ok: true, data: { deleted: true, pageName: args.pageName } }
      }
      return { ok: false, error: `unknown action: ${action}` }
    }

    case 'fortea_code_search': {
      const q = args.q
      if (!q) return { ok: false, error: 'Query "q" is required for code search.' }
      const cwd = args.cwd || deps.cwd
      if (cwd && typeof deps.execFile === 'function') {
        try {
          const runExec = (cmd, gitArgs, opts) => {
            return new Promise((resolve, reject) => {
              let settled = false
              const finish = (err, val) => {
                if (settled) return
                settled = true
                if (err) reject(err)
                else resolve(val)
              }
              const cb = (err, stdout, stderr) => {
                if (err) {
                  err.stdout = stdout
                  err.stderr = stderr
                  finish(err)
                } else {
                  finish(null, { stdout, stderr })
                }
              }
              try {
                const res = deps.execFile(cmd, gitArgs, opts, cb)
                if (res && typeof res.then === 'function') {
                  res.then((val) => finish(null, val), (err) => finish(err))
                }
              } catch (err) {
                finish(err)
              }
            })
          }
          const limit = Math.min(Number(args.limit) || 20, 100)
          // #27: cap globally, not per file (git grep --max-count is per file).
          const gitArgs = ['grep', '-n', '-I', '-e', q]
          if (args.branch) {
            gitArgs.push(args.branch, '--')
          }
          const execRes = await runExec('git', gitArgs, { cwd, maxBuffer: 1024 * 1024 })
          const stdout = (execRes && typeof execRes === 'object' && 'stdout' in execRes) ? execRes.stdout : String(execRes || '')
          const lines = (stdout || '').split('\n').filter(Boolean)
          const allMatches = lines.map((line) => {
            const parts = line.split(':')
            if (parts.length >= 3) {
              return { path: parts[0], line: Number(parts[1]) || 0, text: parts.slice(2).join(':') }
            }
            return { raw: line }
          })
          return wrap({
            ok: true,
            data: {
              items: allMatches.slice(0, limit),
              total_count: allMatches.length,
              truncated: allMatches.length > limit,
              limit,
            },
          })
        } catch (err) {
          if (err && (err.code === 1 || err.code === '1')) {
            return wrap({ ok: true, data: [] })
          }
          return {
            ok: false,
            error: `Local git grep failed in ${cwd}: ${err.message}. Note: Gitea REST API does not provide a remote code search endpoint.`,
          }
        }
      }
      if (client.searchCode) {
        const res = await client.searchCode(owner, repo, pickQuery(args, ['q', 'branch', 'limit']))
        if (!res.ok) {
          return {
            ok: false,
            error: `Gitea REST API does not provide a remote code search endpoint (HTTP ${res.status || 'unknown'}: ${res.error || 'Not Found'}). Run fortea_code_search from an active git worktree/cwd to search locally via git grep.`,
          }
        }
        return wrap(res)
      }
      return {
        ok: false,
        error: 'Gitea REST API does not provide a remote code search endpoint (see issue #292). Run fortea_code_search from an active git worktree/cwd to search locally via git grep.',
      }
    }

    case 'fortea_repo_search':
      return wrap(await client.searchRepos(pickQuery(args, ['q', 'limit'])))
    case 'fortea_repo_get':
      return wrap(await client.getRepo(owner, repo))
    case 'fortea_repo_list': {
      // #93: org selects the organization endpoint; without it, list the
      // repositories the token's user can see.
      const query = pickQuery(args, ['limit', 'page'])
      const org = String(args.org ?? '').trim()
      return wrap(await (org ? client.listOrgRepos(org, query) : client.listMyRepos(query)))
    }
    case 'fortea_repo_contents': {
      const res = await client.getContents(owner, repo, args.path, pickQuery(args, ['ref']))
      // #78: a miss surfaces Forgejo's Go symbol (`GetContentsOrList`) or
      // nothing. Say what was looked for; repo, path and ref are all candidates
      // for a 404 on this endpoint.
      if (!res?.ok && res.status === 404) {
        const wanted = String(args.path ?? '').trim()
        const target = wanted ? `path "${wanted}"` : 'the repository root'
        const at = args.ref ? ` at ref "${args.ref}"` : ''
        return {
          ok: false,
          error: `not found: ${target} in ${owner}/${repo}${at} — the repository, the path or the ref does not exist (or is not accessible to this token).`,
        }
      }
      return wrap(res)
    }
    case 'fortea_repo_commits':
      return wrap(await client.listCommits(owner, repo, pickQuery(args, ['sha', 'limit', 'page'])))
    case 'fortea_repo_compare':
      return wrap(await client.compareCommits(owner, repo, args.range))
    case 'fortea_repo_update': {
      // #94: changing repository state needs the same explicit gate as a rerun.
      if (args.confirm !== true) {
        return { ok: false, error: 'Updating repository settings requires confirm: true (boolean).' }
      }
      const body = {}
      for (const field of REPO_WRITABLE_FIELDS) {
        if (args[field] !== undefined && args[field] !== null) body[field] = args[field]
      }
      if (Object.keys(body).length === 0) {
        return { ok: false, error: `Nothing to update: pass at least one of ${REPO_WRITABLE_FIELDS.join(', ')}.` }
      }
      const patched = await client.updateRepo(owner, repo, body)
      if (!patched?.ok) return wrap(patched)
      // Return the repository as it now reads, not the request echo.
      return wrap(await client.getRepo(owner, repo))
    }
    case 'fortea_notifications':
      return wrap(await client.listNotifications(pickQuery(args, ['status', 'limit', 'page'])))
    case 'fortea_notifications_mark_read': {
      if (args.confirm !== true) {
        return { ok: false, error: 'Marking notifications read requires confirm: true (boolean).' }
      }
      return wrap(await client.markNotificationsRead())
    }
    case 'fortea_user_search':
      return wrap(await client.searchUsers(pickQuery(args, ['q', 'limit'])))
    case 'fortea_project_health': {
      const { buildHealthReport } = await import('../project-health.js')
      return buildHealthReport({ owner, repo, staleDays: args.staleDays }, { client })
    }
    case 'fortea_triage_digest': {
      const { buildTriageDigest } = await import('../triage-digest.js')
      return buildTriageDigest({ owner, repo, staleDays: args.staleDays }, { client })
    }
    case 'fortea_repo_analytics': {
      const { buildAnalytics } = await import('../analytics.js')
      return buildAnalytics({ owner, repo }, { client })
    }
    case 'fortea_mirror_public': {
      const { prepareMirror } = await import('../mirror-public.js')
      return prepareMirror({ source: args.source, target: args.target }, {})
    }
    case 'fortea_repo_bootstrap': {
      const { planBootstrap, applyBootstrap } = await import('../repo-bootstrap.js')
      let bootstrapOwner = String(args.owner || '').trim()
      if (args.apply === true) {
        return applyBootstrap({ name: args.name, description: args.description, private: args.private, owner: bootstrapOwner }, { client })
      }
      // #92: show the namespace a dry run would target. Without an explicit
      // owner, resolve the authenticated user so `<owner>/<name>` is concrete.
      if (!bootstrapOwner) {
        try {
          const me = await client.getUser()
          if (me?.ok) bootstrapOwner = String(me.data?.login || me.data?.username || '').trim()
        } catch { /* keep the readable placeholder */ }
      }
      return planBootstrap({ name: args.name, description: args.description, private: args.private, owner: bootstrapOwner })
    }
    case 'fortea_duty_report': {
      const { buildDutyReport } = await import('../duty-officer.js')
      return buildDutyReport({ owner, repo, lastCheckAt: args.lastCheckAt, staleDays: args.staleDays }, { client })
    }
    case 'fortea_scheduled_checks': {
      const { addJob, listJobs, runJob } = await import('../scheduler.js')
      if (args.action === 'list') {
        return { ok: true, data: { jobs: listJobs(schedulerStore) } }
      }
      if (args.action === 'add') {
        const r = addJob(schedulerStore, { name: args.name, schedule: args.schedule, owner, repo, action: args.checkType || 'health', dryRun: args.dryRun !== false })
        return r
      }
      if (args.action === 'run') {
        const job = schedulerStore.jobs.get(String(args.name || ''))
        if (!job) return { ok: false, error: `job not found: ${args.name}` }
        const executor = job.action === 'triage'
          ? async () => (await import('../triage-digest.js')).buildTriageDigest({ owner: job.owner, repo: job.repo }, { client })
          : job.action === 'inbox'
            ? async () => (await import('../review-inbox.js')).buildReviewInbox({ owner: job.owner, repo: job.repo, user: '' }, { client })
            : async () => (await import('../project-health.js')).buildHealthReport({ owner: job.owner, repo: job.repo }, { client })
        return runJob(job, executor)
      }
      return { ok: false, error: `unknown action: ${args.action}` }
    }
    case 'fortea_branch_protection_get': {
      const { getBranchProtectionRule } = await import('../branch-protection.js')
      return getBranchProtectionRule({ ...args, owner: args.owner || owner, repo: args.repo || repo }, { ...deps, client })
    }
    case 'fortea_branch_protection_set': {
      const { setBranchProtectionRule } = await import('../branch-protection.js')
      return setBranchProtectionRule({ ...args, owner: args.owner || owner, repo: args.repo || repo }, { ...deps, client })
    }
    case 'fortea_deploy_keys': {
      const { listDeployKeys, addDeployKey, deleteDeployKey } = await import('../branch-protection.js')
      const action = args.action || 'list'
      if (action === 'list') return listDeployKeys({ ...args, owner: args.owner || owner, repo: args.repo || repo }, { ...deps, client })
      if (action === 'add') return addDeployKey({ ...args, owner: args.owner || owner, repo: args.repo || repo }, { ...deps, client })
      if (action === 'delete') return deleteDeployKey({ ...args, owner: args.owner || owner, repo: args.repo || repo }, { ...deps, client })
      return { ok: false, error: `unknown deploy key action: ${action}` }
    }
    case 'fortea_security_audit': {
      const { auditBranchSecurity } = await import('../branch-protection.js')
      return auditBranchSecurity({ ...args, owner: args.owner || owner, repo: args.repo || repo }, { ...deps, client })
    }
    case 'fortea_mirror_sync_status': {
      const { getMirrorSyncStatus, triggerMirrorSync } = await import('../mirror-dashboard.js')
      const action = args.action || 'status'
      if (action === 'sync') {
        return triggerMirrorSync({ ...args, owner: args.owner || owner, repo: args.repo || repo, repoDir: args.repoDir || args.path || '' }, { ...deps, client })
      }
      return getMirrorSyncStatus({ ...args, owner: args.owner || owner, repo: args.repo || repo, repoDir: args.repoDir || args.path || '' }, { ...deps, client })
    }
    case 'fortea_webhook_sandbox': {
      const { getWebhookHistory, getWebhookEntry, replayWebhook, clearWebhookHistory } = await import('../webhook-sandbox.js')
      const action = args.action || 'list'
      if (action === 'list') {
        return { ok: true, data: { entries: getWebhookHistory(args) } }
      }
      if (action === 'get') {
        const entry = getWebhookEntry(args.id)
        if (!entry) return { ok: false, error: `Webhook event '${args.id}' not found in sandbox.` }
        return { ok: true, data: entry }
      }
      if (action === 'replay') {
        const { pushNotify } = await import('../push-notify.js')
        return replayWebhook(args.id || args.payload, {
          eventsStore: deps.eventsStore,
          giteaEventsService: deps.giteaEventsService,
          pushNotify,
          notifyWebhook: deps.settings?.notifyWebhook,
        })
      }
      if (action === 'clear') {
        if (args.confirm !== true) return { ok: false, error: 'Clearing webhook sandbox buffer requires confirm: true.' }
        return clearWebhookHistory()
      }
      return { ok: false, error: `unknown webhook sandbox action: ${action}` }
    }
    default:
      return { ok: false, error: `Unknown repo tool: ${name}` }
  }
}
