/**
 * enrichChip: enriches git-chip with PR/CI data and mirror synchronization lag.
 * Open PR for current branch, CI status for current SHA, and mirror lag alert.
 * Read-only; returns neutral values if Gitea config is absent.
 *
 * The repository is checked once first. A missing/unreadable repository returns
 * a neutral result with a `skip` marker so the caller can back off instead of
 * asking for its pulls, actions and mirrors on every poll.
 */

const NEUTRAL = Object.freeze({ prNumber: null, ciFailed: false, mirrorWarning: false, mirrorLag: 0 })
const MISSING_RETRY_MS = 60 * 60 * 1000
const TRANSIENT_RETRY_MS = 5 * 60 * 1000

function neutral(skip = '', retryAfterMs = 0) {
  const result = { ok: true, data: { ...NEUTRAL } }
  if (skip) {
    result.skip = skip
    result.retryAfterMs = retryAfterMs
  }
  return result
}

function skipForStatus(status) {
  const code = Number(status) || 0
  if (code === 404) return { skip: 'missing', retryAfterMs: MISSING_RETRY_MS }
  if (code === 401 || code === 403) return { skip: 'auth', retryAfterMs: MISSING_RETRY_MS }
  if (code === 429) return { skip: 'rate', retryAfterMs: TRANSIENT_RETRY_MS }
  return { skip: 'server', retryAfterMs: TRANSIENT_RETRY_MS }
}

export async function enrichChip({ branch = '', headSha = '', owner = '', repo = '', repoDir = '' } = {}, deps = {}) {
  const client = deps.client
  if (!client || !owner || !repo) return neutral()

  // Stop at the first request when the repository does not exist or cannot be
  // read. Everything after this point is optional enrichment.
  let repoData
  if (typeof client.getRepo === 'function') {
    let repoRes
    try {
      repoRes = await client.getRepo(owner, repo)
    } catch (err) {
      repoRes = { ok: false, status: 0, error: err?.message || String(err) }
    }
    if (!repoRes?.ok) {
      const skip = skipForStatus(repoRes?.status)
      return neutral(skip.skip, skip.retryAfterMs)
    }
    repoData = repoRes
  }

  const [pullsRes, runsRes, pmRes] = await Promise.all([
    branch && typeof client.listPulls === 'function'
      ? client.listPulls(owner, repo, { state: 'open', limit: 20 }).catch(() => null)
      : Promise.resolve(null),
    headSha && typeof client.listActionsRuns === 'function'
      ? client.listActionsRuns(owner, repo, { limit: 10 }).catch(() => null)
      : Promise.resolve(null),
    typeof client.listPushMirrors === 'function'
      ? client.listPushMirrors(owner, repo).catch(() => null)
      : Promise.resolve(null),
  ])

  let prNumber = null
  let ciFailed = false
  let mirrorWarning = false
  let mirrorLag = 0

  const pulls = pullsRes?.ok && Array.isArray(pullsRes.data) ? pullsRes.data : []
  const match = pulls.find((p) => p.head?.ref === branch || (p.head?.ref || '').replace('refs/heads/', '') === branch)
  if (match) prNumber = match.number

  const runs = runsRes?.ok ? (runsRes.data?.workflow_runs || []) : []
  ciFailed = runs.some((r) => r.head_sha === headSha && (r.status === 'failure' || r.conclusion === 'failure'))

  const pushMirrors = pmRes?.ok && Array.isArray(pmRes.data) ? pmRes.data : []
  if (pushMirrors.length > 0 && pushMirrors[0].last_error) mirrorWarning = true

  // Check git mirror lag if repoDir is provided. Reuse the repo and push-mirror
  // responses above so this never performs a second set of API calls.
  if (repoDir && deps.execFile) {
    try {
      const { getMirrorSyncStatus } = await import('./mirror-dashboard.js')
      const prefetched = {}
      if (repoData !== undefined) prefetched.repo = repoData
      if (pmRes !== null) prefetched.pushMirrors = pushMirrors
      const ms = await getMirrorSyncStatus(
        { owner, repo, branch, repoDir },
        { client, execFile: deps.execFile, prefetched },
      )
      if (ms?.ok && ms.data) {
        mirrorLag = ms.data.lag || 0
        if (ms.data.warning || ms.data.lag > 1 || ms.data.status === 'error') {
          mirrorWarning = true
        }
      }
    } catch { /* mirror check must never throw or fail chip */ }
  }

  return { ok: true, data: { prNumber, ciFailed, mirrorWarning, mirrorLag } }
}
