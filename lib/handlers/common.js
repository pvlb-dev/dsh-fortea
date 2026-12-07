import { resolveRepo } from '../repo.js'
import { credentialRefStatus } from '../secrets.js'
import { runWorktreeAction } from '../git-local.js'

export const schedulerStore = { jobs: new Map() }

export function guardMerge(args = {}) {
  if (args.confirm === true) return { ok: true }
  return { ok: false, error: 'Merge requires confirm: true (boolean).' }
}

export const LOCAL_TOOLS = new Set([
  'fortea_worktree_list',
  'fortea_worktree_add',
  'fortea_worktree_use',
  'fortea_worktree_remove',
  'fortea_worktree_gc',
  'fortea_git_graph',
])

export const NO_REPO = new Set([
  'fortea_repo_search',
  'fortea_repo_list',
  'fortea_flavor',
  'fortea_whoami',
  'fortea_issue_search',
  'fortea_issue_lint',
  'fortea_user_search',
  'fortea_notifications',
  'fortea_notifications_mark_read',
  'fortea_mirror_public',
  'fortea_repo_bootstrap',
  'fortea_issue_templates',
  'fortea_release_assistant',
  'fortea_memory_brain_sync',
  'fortea_ci_logs_analyze',
  'fortea_action_card',
  "fortea_packages_list",
  "fortea_package_get",
  "fortea_package_delete",
  "fortea_package_config",
  "fortea_release_plan",
  "fortea_webhook_sandbox",
  ...LOCAL_TOOLS,
])

export function configuredError(deps) {
  const cred = credentialRefStatus(deps.settings?.tokenEnv || 'GITEA_TOKEN')
  if (!cred.ok) return { ok: false, error: cred.error }
  if (!deps.configured?.baseUrl) {
    return { ok: false, error: 'Configure the Gitea instance URL in Settings.' }
  }
  if (!deps.configured?.token) {
    return { ok: false, error: `Set the credential named ${cred.name} in DSH credentials.` }
  }
  return null
}

export const RECORD_KEYS = [
  'number', 'title', 'name', 'merged', 'mergeable', 'has_issues', 'has_conflicts', 'state', 'id',
  'body', 'html_url', 'full_name', 'created_at', 'updated_at', 'closed_at', 'merged_at',
  'sub_url', 'last_commit',
  'login', 'path', 'line', 'text', 'branch', 'dirty', 'head', 'base', 'ref', 'current', 'repoDir',
  'comments', 'content', 'type', 'mine',
  'labels', 'assignees', 'assignee', 'milestone', 'repository', 'pull_request', 'state_reason',
  'comments_count', 'workflow_runs', 'workflow_jobs', 'jobs', 'total_count', 'sha', 'size', 'download_url', 'encoding',
  'target', 'commit', 'commits', 'author', 'committer', 'parents', 'stats', 'files', 'tag_name', 'metrics',
  'summary', 'healthScore', 'issues', 'pulls', 'runs', 'truncated', 'sampleSize', 'inspectedCount',
  'diff', 'stat', 'filesCount', 'dryRun', 'deleted', 'preview', 'reactions', 'checks', 'ready',
  'needConfirm', 'notes', 'raw', 'items', 'entries', 'additions', 'deletions', 'conclusion', 'status',
  'filename', 'changes', 'patch',
  'packages', 'version', 'versions', 'creator', 'changelog', 'nextVersion',
  'currentVersion', 'bump', 'securitySafe', 'securityWarnings', 'snippet',
  'instructions', 'count',
  'reviewers', 'confidence', 'recommendations', 'score', 'rule', 'keyFingerprint',
  'branch_name', 'required_approvals', 'block_force_push', 'enable_push', 'enable_push_whitelist',
  'push_whitelist_usernames', 'require_review', 'enable_status_check', 'status_check_contexts',
  'fingerprint', 'read_only', 'key_id', 'protected', 'branchProtection',
  'lag', 'mirror_remote', 'mirrorRemote', 'mirror_sha', 'mirrorSha', 'local_sha', 'localSha',
  'push_mirrors', 'pull_mirror', 'last_sync', 'lastSync', 'last_error', 'lastError',
  'sync_triggered', 'syncTriggered', 'warning',
  'raw_size', 'rawSize', 'signature_status', 'signatureStatus', 'source_ip', 'sourceIp',
  'replayed', 'event_id', 'eventId', 'cleared', 'event', 'action', 'receivedAt',
  // QA sweep 2026-10-24: fields the new formatters need to survive slimRecord.
  'subject', 'reason', 'unread', 'label', 'old_title', 'new_title', 'removed_label', 'removed_assignee', 'reaction',
  'limit', 'total', 'head_branch', 'head_sha', 'run_number', 'workflow_id', 'ahead_by', 'behind_by',
  'areas', 'testFiles', 'risks', 'totalAdditions', 'totalDeletions', 'approvedBy', 'missing',
  'verdict', 'questions', 'hasTests', 'mergeStatus', 'headBranch', 'baseBranch',
  'steps', 'note', 'present', 'policy', 'validation', 'violations', 'template', 'riskChecklistNeeded', 'readOnly',
  // #78: repo search rows need the private flag next to owner/repo.
  'private',
  // #93/#94: repository metadata and settings a repo PATCH can change.
  'description', 'default_branch', 'clone_url', 'archived', 'has_wiki', 'has_pull_requests',
]

export function slimRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const out = {}
  for (const key of RECORD_KEYS) {
    if (value[key] !== undefined && value[key] !== null) out[key] = value[key]
  }
  // #7: label objects returned directly by `fortea_labels list` are not nested
  // under an issue, so the generic key list drops their colour/description.
  // Keep them for label-shaped records so the formatter can show both.
  if (value.id != null && value.name != null && value.color != null) {
    out.color = value.color
    if (value.description != null) out.description = value.description
  }
  if (value.user?.login) out.user_login = value.user.login
  if (value.mine !== undefined) out.mine = Boolean(value.mine)
  if (Array.isArray(value.labels)) {
    out.labels = value.labels.map((l) => (l && typeof l === 'object' ? {
      id: l.id,
      name: l.name,
      color: l.color,
      description: l.description,
    } : l))
  }
  if (value.milestone && typeof value.milestone === 'object') {
    out.milestone = {
      id: value.milestone.id,
      title: value.milestone.title || value.milestone.name,
      state: value.milestone.state,
      due_on: value.milestone.due_on,
    }
  }
  if (Array.isArray(value.assignees)) {
    out.assignees = value.assignees.map((a) => (a && typeof a === 'object' ? (a.login || a.username || a.name || a) : a))
  }
  if (Array.isArray(value.comments)) {
    out.comments = value.comments.map((c) => ({
      id: c.id,
      user: c.user?.login || c.user_login || c.login || 'unknown',
      body: c.body || '',
      created_at: c.created_at,
      updated_at: c.updated_at,
      ...(c.mine !== undefined ? { mine: Boolean(c.mine) } : {}),
    }))
  }
  return out
}

export function getLoggerWarn(logger) {
  if (logger && typeof logger.warn === 'function') {
    return (...args) => logger.warn(...args)
  }
  return (...args) => console.warn(...args)
}

export async function annotateCommentsWithMine(comments, client, logger) {
  if (!Array.isArray(comments) || comments.length === 0 || !client?.getUser) return comments
  let meLogin = ''
  const warn = getLoggerWarn(logger)
  try {
    const meRes = await client.getUser()
    if (meRes?.ok && meRes.data?.login) {
      meLogin = String(meRes.data.login).toLowerCase()
    } else if (meRes && !meRes.ok) {
      /* bestEffort: mine is not critical for reading comments */
      warn('[dsh-fortea] getUser returned non-ok response:', meRes.error || meRes.status)
    }
  } catch (err) {
    /* bestEffort: mine is not critical for reading comments */
    warn('[dsh-fortea] getUser failed while annotating comments:', err?.message || String(err))
  }
  if (!meLogin) {
    return comments
  }
  for (const c of comments) {
    if (c && typeof c === 'object') {
      const authorLogin = String(c.user?.login || c.user?.username || c.user_login || c.login || '').toLowerCase()
      c.mine = Boolean(authorLogin && authorLogin === meLogin)
    }
  }
  return comments
}

export function unwrapPayload(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.data)) {
    return raw.data
  }
  return raw
}

export function wrap(apiResult) {
  if (!apiResult?.ok) {
    return { ok: false, error: apiResult?.error || `HTTP ${apiResult?.status || 0}` }
  }
  const raw = unwrapPayload(apiResult.data)
  // #231: an endpoint that answers with an empty body (Gitea's merge does) leaves
  // `data` undefined. Returning `{ ok: true, data: undefined }` breaks the harness
  // contract — JSON drops the key, so the tool result is rejected as "not lossless
  // JSON" even though the call succeeded. Omit the field when there is no payload.
  if (raw === undefined) return { ok: true }
  if (Array.isArray(raw)) {
    return { ok: true, data: raw.map(slimRecord) }
  }
  return { ok: true, data: slimRecord(raw) }
}

/**
 * #231: make any tool result survive JSON round-tripping. `undefined` object keys,
 * non-finite numbers, `Date` and `BigInt` values all lose information on
 * serialization, which the harness rejects as "not lossless JSON".
 */
export function toLossless(value, stack = new Set()) {
  if (value === undefined || value === null) return value === undefined ? undefined : null
  const type = typeof value
  if (type === 'number') return Number.isFinite(value) ? value : null
  if (type === 'bigint') return value.toString()
  if (type === 'function' || type === 'symbol') return undefined
  if (type !== 'object') return value
  if (value instanceof Date) return value.toISOString()
  if (stack.has(value)) return undefined
  stack.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const clean = toLossless(item, stack)
        return clean === undefined ? null : clean
      })
    }
    const out = {}
    for (const key of Object.keys(value)) {
      const clean = toLossless(value[key], stack)
      if (clean !== undefined) out[key] = clean
    }
    return out
  } finally {
    stack.delete(value)
  }
}

export function asNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : value
}

export function pickQuery(args, keys) {
  const query = {}
  for (const key of keys) {
    const value = args[key]
    if (value !== undefined && value !== null && value !== '') query[key] = value
  }
  return query
}

export const LEGACY_MAP = {
  fortea_label_list: ['fortea_labels', 'list'],
  fortea_label_create: ['fortea_labels', 'create'],
  fortea_label_delete: ['fortea_labels', 'delete'],
  fortea_issue_set_labels: ['fortea_labels', 'set'],
  fortea_milestone_list: ['fortea_milestones', 'list'],
  fortea_milestone_create: ['fortea_milestones', 'create'],
  fortea_milestone_update: ['fortea_milestones', 'update'],
  fortea_milestone_delete: ['fortea_milestones', 'delete'],
  fortea_reaction_add: ['fortea_reactions', 'add'],
  fortea_reaction_delete: ['fortea_reactions', 'delete'],
  fortea_reaction_list: ['fortea_reactions', 'list'],
  fortea_release_list: ['fortea_releases', 'list'],
  fortea_release_create: ['fortea_releases', 'create'],
  fortea_release_update: ['fortea_releases', 'update'],
  fortea_release_delete: ['fortea_releases', 'delete'],
  fortea_release_now: ['fortea_releases', 'plan'],
  fortea_release_notes: ['fortea_releases', 'notes'],
  fortea_ci_status: ['fortea_ci', 'status'],
  fortea_ci_jobs: ['fortea_ci', 'jobs'],
  fortea_ci_rerun: ['fortea_ci', 'rerun'],
  fortea_ci_explain: ['fortea_ci', 'explain'],
  fortea_repo_branches: ['fortea_branches', 'list'],
  fortea_repo_branch_create: ['fortea_branches', 'create'],
  fortea_repo_branch_delete: ['fortea_branches', 'delete'],
  fortea_repo_tags: ['fortea_tags', 'list'],
  fortea_repo_tag_create: ['fortea_tags', 'create'],
  fortea_repo_tag_delete: ['fortea_tags', 'delete'],
  fortea_webhook_list: ['fortea_webhooks', 'list'],
  fortea_webhook_create: ['fortea_webhooks', 'create'],
  fortea_webhook_delete: ['fortea_webhooks', 'delete'],
  fortea_org_list: ['fortea_org', 'list'],
  fortea_org_repos: ['fortea_org', 'repos'],
  fortea_org_members: ['fortea_org', 'members'],
  fortea_org_teams: ['fortea_org', 'teams'],
  fortea_repo_create_org: ['fortea_org', 'create_repo'],
  fortea_wiki_pages: ['fortea_wiki', 'list'],
  fortea_wiki_page: ['fortea_wiki', 'get'],
}
