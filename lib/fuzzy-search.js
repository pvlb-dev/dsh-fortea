/**
 * #77 spike: a keyword matcher for the dispatcher's free-text operation.
 *
 * The dispatcher's cost is not the call, it is the 99-line catalog that rides
 * in the tool description on every turn (~9 KB). For a 2B-4B local model that
 * is a large slice of the context, and `fortea_help` does not help: the model
 * must already know a name to ask for help. This module answers "which
 * operation did the model mean?" from plain words, so the description can
 * shrink to a few lines and `gitea` can resolve the operation server-side.
 *
 * Pure module: no DSH imports, no network. `TOOL_DEFS` is the only input, and
 * every score is derived from a name, a description and a small curated
 * synonym/keyword map, so the matcher works for any plugin's defs and stays
 * unit-testable without a model.
 *
 * Design notes:
 * - Query-side expansion only. `pull request` becomes `pr`; the tool names are
 *   never rewritten, so an exact name always resolves first.
 * - Rare words weigh more (idf over the def set): "issue" is cheap, "rebase"
 *   is expensive, which is what separates `fortea_pr_rebase` from
 *   `fortea_pr_merge`.
 * - Coverage matters: a def matching every query token beats one matching the
 *   loudest token twice.
 * - Confidence is a threshold plus a margin. Below it the caller returns the
 *   closest names instead of guessing, because a wrong `fortea_pr_merge` is
 *   worse than one extra turn.
 *
 * @module dsh-gitea/fuzzy-search
 */

/** Weight of a token that appears in the operation name. */
const NAME_WEIGHT = 4
/** Weight of a curated keyword. */
const KEYWORD_WEIGHT = 3
/** Weight of a token that appears only in the description. */
const DESC_WEIGHT = 1
/** A confident match must clear this score. */
const MIN_SCORE = 3
/** Weight of a one-edit typo match: below a curated keyword (3). */
const TYPO_WEIGHT = 2
/** Shortest token eligible for the typo fallback; shorter ones are noise. */
const TYPO_MIN_LEN = 5
/** ...and beat the runner-up by this factor (a tie is ambiguous). */
const CONFIDENCE_MARGIN = 1.25

/**
 * #79: the instance's own name is not evidence of intent. `gitea`/`forgejo`
 * appear in nearly every def's text, so a query that matched *only* these
 * tokens has told us nothing about which operation is wanted.
 */
const GENERIC_TOKENS = new Set(['gitea', 'forgejo', 'fortea', 'git'])

/**
 * #96: generic name verbs. Operation names read `<noun>_<verb>` as often as
 * `<verb>_<noun>` (`issue_set_assignee`, `branch_protection_set`,
 * `worktree_add`), so a verb can match a *name* token at full weight without
 * saying what to act on. Matching only these words is not intent; and when the
 * ask names a specific noun, the operation whose name carries that noun wins
 * over one that only matched the verb (`set the milestone on issue 4` is
 * `fortea_milestones`, not `fortea_issue_set_assignee`).
 */
const GENERIC_NAME_VERBS = new Set(['set', 'get', 'add', 'use', 'run', 'list'])

/** True when a token is too generic to prove *what* the ask is about. */
function weakEvidence(token) {
  return GENERIC_TOKENS.has(token) || GENERIC_NAME_VERBS.has(token)
}

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'at', 'by',
  'with', 'from', 'about', 'into', 'over', 'after', 'before', 'this', 'that',
  'these', 'those', 'it', 'its', 'is', 'are', 'was', 'were', 'be', 'been',
  'being', 'do', 'does', 'did', 'can', 'could', 'would', 'should', 'please',
  'me', 'my', 'our', 'us', 'i', 'we', 'you', 'your', 'he', 'she', 'they',
  'them', 'there', 'here', 'what', 'which', 'who', 'whom', 'when', 'where',
  'why', 'how', 'all', 'any', 'some', 'one', 'two', 'again', 'also', 'just',
  'now', 'then', 'so', 'if', 'not', 'no', 'yes', 'ok', 'okay', 'go', 'get',
  'make', 'use', 'using', 'give', 'need', 'want', 'let', 'lets', 'has', 'have',
  'had', 'very', 'much', 'more', 'most', 'other', 'same', 'such', 'than',
])

/** Multi-word phrases, applied before tokenizing. */
const PHRASES = [
  ['open a pr', 'create'],
  ['open a pull request', 'create'],
  ['pull request', 'pr'],
  ['pull requests', 'pr'],
  ['merge request', 'pr'],
  ['merge requests', 'pr'],
  ['who am i', 'whoami'],
  ['ci pipeline', 'ci'],
  ['git graph', 'graph'],
  ['branch protection', 'protection'],
  ['deploy key', 'deploy'],
  ['deploy keys', 'deploy'],
  ['auto merge', 'auto_merge'],
  ['merge readiness', 'readiness'],
  ['release notes', 'release'],
  ['security audit', 'security'],
  ['project health', 'health'],
  ['duty report', 'duty'],
  ['scheduled check', 'scheduled'],
  ['scheduled checks', 'scheduled'],
  ['issue templates', 'template'],
  ['issue template', 'template'],
]

/**
 * Query token -> canonical tokens. Keep this small and obvious: every entry
 * is a word a model might actually emit for this domain. Adding noise here
 * hurts precision more than it helps recall.
 */
const SYNONYMS = {
  pull: ['pr'],
  prs: ['pr'],
  mr: ['pr'],
  mrs: ['pr'],
  ticket: ['issue'],
  tickets: ['issue'],
  bug: ['issue'],
  bugs: ['issue'],
  repository: ['repo'],
  repositories: ['repo'],
  pipeline: ['ci'],
  pipelines: ['ci'],
  build: ['ci'],
  builds: ['ci'],
  actions: ['ci'],
  checks: ['ci'],
  approve: ['submit'],
  approved: ['submit'],
  approval: ['submit'],
  publish: ['release'],
  version: ['release'],
  changelog: ['release'],
  inbox: ['notification'],
  unread: ['notification'],
  docs: ['wiki'],
  documentation: ['wiki'],
  // Gitea "workflow" means Actions: the CI operation family is the closest
  // answer. Without this, `fortea_issue_flow` (keywords: flow, plan, branch)
  // swallowed "workflow" and answered a planning tool for a CI ask (#98).
  workflow: ['ci'],
  workflows: ['ci'],
  registry: ['package'],
  npm: ['package'],
  pypi: ['package'],
  oci: ['package'],
  docker: ['package'],
  organization: ['org'],
  team: ['org'],
  teams: ['org'],
  hook: ['webhook'],
  hooks: ['webhook'],
  checkout: ['worktree'],
  sha: ['commit'],
  log: ['commit'],
  history: ['commit'],
  changes: ['diff'],
  patch: ['diff'],
  delta: ['diff'],
  healthcheck: ['health'],
  digest: ['triage'],
  assign: ['assignee'],
  assigned: ['assignee'],
  emoji: ['reaction'],
  reactions: ['reaction'],
  duplicates: ['duplicate'],
  crash: ['incident'],
  crashers: ['incident'],
  worktrees: ['worktree'],
  milestones: ['milestone'],
  labels: ['label'],
  tags: ['tag'],
  branches: ['branch'],
  releases: ['release'],
  packages: ['package'],
  users: ['user'],
  wikis: ['wiki'],
  notifications: ['notification'],
  commits: ['commit'],
  issues: ['issue'],
  pr: ['pr'],
  ci: ['ci'],
  rebase: ['rebase'],
  stack: ['stack'],
  conflict: ['conflict'],
  conflicts: ['conflict'],
}

/**
 * Curated keywords for operations whose name/description are too terse for a
 * plain word match. Keep them short; the description already carries the prose.
 */
const KEYWORDS = {
  fortea_issue_close: ['close', 'resolve', 'done', 'finish'],
  fortea_issue_create: ['file', 'report', 'new', 'open'],
  fortea_issue_get: ['show', 'view', 'read'],
  fortea_issue_list: ['list', 'open', 'all'],
  fortea_issue_search: ['find', 'search', 'lookup'],
  fortea_issue_update: ['edit', 'change', 'retitle'],
  fortea_issue_set_assignee: ['assign', 'hand', 'owner'],
  fortea_issue_comment: ['comment', 'reply', 'note'],
  fortea_issue_timeline: ['history', 'events', 'timeline'],
  fortea_issue_lint: ['lint', 'check', 'definition'],
  fortea_issue_duplicates: ['duplicate', 'similar'],
  fortea_batch_issue_ops: ['bulk', 'batch', 'many'],
  fortea_issue_flow: ['flow', 'plan', 'branch'],
  fortea_issue_to_pr: ['convert', 'pull', 'flow'],
  fortea_labels: ['label', 'tag', 'color', 'colour'],
  fortea_label_bootstrap: ['bootstrap', 'house', 'taxonomy'],
  fortea_label_auto: ['automation', 'auto', 'rule'],
  fortea_milestones: ['milestone', 'due', 'deadline'],
  fortea_reactions: ['emoji', 'reaction', 'react'],
  fortea_pr_list: ['list', 'open', 'closed'],
  fortea_pr_get: ['show', 'view', 'read'],
  fortea_pr_create: ['open', 'new', 'create'],
  fortea_pr_diff: ['diff', 'changes', 'patch'],
  fortea_pr_files: ['files', 'changed'],
  fortea_pr_comment: ['comment', 'reply'],
  fortea_pr_line_comment: ['inline', 'line', 'suggestion'],
  fortea_pr_merge: ['merge', 'land', 'squash', 'rebase'],
  fortea_auto_merge: ['auto', 'automatic', 'green'],
  fortea_pr_merge_status: ['mergeable', 'status', 'conflict'],
  fortea_merge_readiness: ['ready', 'readiness', 'gate', 'checklist'],
  fortea_pr_review: ['review', 'risk', 'summary'],
  fortea_ai_review: ['ai', 'review', 'diff'],
  fortea_pr_reviews: ['reviews', 'history', 'approvals'],
  fortea_pr_submit_review: ['approve', 'request', 'changes', 'review'],
  fortea_review_inbox: ['inbox', 'triage', 'waiting'],
  fortea_review_escalate: ['escalate', 'stale', 'ping'],
  fortea_suggest_reviewers: ['reviewers', 'suggest', 'codeowners'],
  fortea_pr_rebase: ['rebase', 'onto', 'fresh'],
  fortea_pr_stack_status: ['stack', 'chain', 'dependency'],
  fortea_pr_stack_rebase: ['stack', 'rebase', 'child'],
  fortea_conflict_analyze: ['conflict', 'merge', 'hunk'],
  fortea_pr_conflict_resolve: ['conflict', 'resolve', 'apply'],
  fortea_repo_contents: ['file', 'readme', 'md', 'contents', 'show', 'browse', 'view'],
  fortea_repo_commits: ['commits', 'log', 'history'],
  fortea_repo_compare: ['compare', 'diff', 'between'],
  fortea_repo_search: ['search', 'find', 'repos'],
  fortea_code_search: ['find', 'search', 'grep', 'code', 'read'],
  fortea_repo_bootstrap: ['scaffold', 'template', 'new'],
  fortea_repo_analytics: ['analytics', 'metrics', 'stats'],
  fortea_branches: ['branch', 'branches', 'create', 'delete'],
  fortea_tags: ['tag', 'tags', 'version'],
  fortea_mirror_public: ['mirror', 'public', 'sanitize'],
  fortea_mirror_sync_status: ['mirror', 'sync', 'lag'],
  fortea_project_health: ['health', 'status', 'stale'],
  fortea_triage_digest: ['triage', 'digest', 'daily'],
  fortea_duty_report: ['duty', 'report', 'snapshot'],
  fortea_scheduled_checks: ['scheduled', 'cron', 'recurring'],
  fortea_branch_protection_get: ['protection', 'rules'],
  fortea_branch_protection_set: ['protection', 'protect', 'require', 'reviews'],
  fortea_security_audit: ['security', 'audit', 'force', 'push'],
  fortea_deploy_keys: ['deploy', 'key', 'keys', 'ssh'],
  fortea_webhooks: ['webhook', 'hook', 'event'],
  fortea_webhook_sandbox: ['webhook', 'replay', 'buffer'],
  fortea_org: ['org', 'organization', 'members', 'teams'],
  fortea_wiki: ['wiki', 'page', 'docs', 'markdown'],
  fortea_notifications: ['notification', 'inbox', 'unread'],
  fortea_notifications_mark_read: ['read', 'notification', 'clear'],
  fortea_user_search: ['user', 'people', 'find'],
  fortea_whoami: ['whoami', 'identity', 'token', 'me'],
  fortea_flavor: ['flavor', 'gitea', 'forgejo', 'version'],
  fortea_worktree_list: ['worktree', 'list', 'checkouts'],
  fortea_worktree_add: ['worktree', 'add', 'create', 'checkout'],
  fortea_worktree_use: ['worktree', 'switch', 'pin'],
  fortea_worktree_remove: ['worktree', 'remove', 'delete'],
  fortea_worktree_gc: ['worktree', 'garbage', 'prune', 'cleanup'],
  fortea_git_graph: ['graph', 'log', 'commits', 'lanes'],
  fortea_action_card: ['card', 'ui', 'button'],
  fortea_releases: ['release', 'tag', 'publish', 'cut', 'new', 'version'],
  fortea_release_plan: ['release', 'semver', 'changelog', 'bump'],
  fortea_release_assistant: ['release', 'semver', 'notes', 'preflight'],
  fortea_ci: ['ci', 'runs', 'jobs', 'pipeline', 'rerun'],
  fortea_ci_logs_analyze: ['ci', 'logs', 'failure', 'root', 'cause'],
  fortea_packages_list: ['package', 'registry', 'versions'],
  fortea_package_get: ['package', 'version', 'metadata'],
  fortea_package_delete: ['package', 'delete', 'remove'],
  fortea_package_config: ['package', 'registry', 'npmrc', 'pip', 'docker'],
  fortea_task_tracker_sync: ['task', 'tracker', 'sync', 'board'],
  fortea_memory_brain_sync: ['memory', 'brain', 'index', 'facts'],
  fortea_incident_report: ['incident', 'crash', 'alert', 'report'],
}

/** Lower-case, split on non-alphanumerics. */
function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
}

/**
 * Very light singular/verb stem. Only the suffix families this domain uses:
 * `issues`/`issue`, `merges`/`merge`/`merged`/`merging`, `releases`/`release`.
 */
function stem(token) {
  let s = String(token || '')
  if (s.length <= 2) return s
  if (s.endsWith('ies') && s.length > 4) s = `${s.slice(0, -3)}y`
  else if (s.endsWith('es') && s.length > 3) s = s.slice(0, -2)
  else if (s.endsWith('s') && s.length > 2 && !/(?:ss|us|os|is)$/.test(s)) s = s.slice(0, -1)
  if (s.endsWith('ing') && s.length > 4) s = s.slice(0, -3)
  else if (s.endsWith('ed') && s.length > 3) s = s.slice(0, -2)
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1)
  return s
}

/**
 * Same expansion as queryTokens, but keeps stopwords: a name token such as
 * `get` in `pr_get` is the action, and dropping it would make the subset gate
 * blind to it.
 */
function queryTokensRaw(query) {
  let text = ` ${String(query || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
  for (const [phrase, canonical] of PHRASES) text = text.split(` ${phrase} `).join(` ${canonical} `)
  const out = []
  for (const raw of text.trim().split(/\s+/).filter(Boolean)) {
    for (const token of SYNONYMS[raw] || [raw]) {
      const s = stem(token)
      if (s) out.push(s)
    }
  }
  return [...new Set(out)]
}

/** Expand a raw query into canonical, stemmed tokens. */
export function queryTokens(query) {
  let text = ` ${String(query || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
  for (const [phrase, canonical] of PHRASES) text = text.split(` ${phrase} `).join(` ${canonical} `)
  const out = []
  for (const raw of text.trim().split(/\s+/).filter(Boolean)) {
    if (STOPWORDS.has(raw)) continue
    for (const token of SYNONYMS[raw] || [raw]) {
      const s = stem(token)
      if (s && !STOPWORDS.has(s)) out.push(s)
    }
  }
  return [...new Set(out)]
}

/**
 * Build the inverted index for a def list. `df`/`idf` are computed from the
 * docs themselves, so a plugin with a different corpus needs no tuning.
 */
export function buildSearchIndex(defs) {
  const docs = (Array.isArray(defs) ? defs : []).map((def) => {
    const terms = new Map()
    const add = (token, weight) => {
      const t = stem(token)
      if (!t || STOPWORDS.has(t)) return
      terms.set(t, Math.max(terms.get(t) || 0, weight))
    }
    for (const token of tokenize(String(def.name || '').replace(/^fortea_/, ''))) add(token, NAME_WEIGHT)
    for (const token of KEYWORDS[def.name] || []) add(token, KEYWORD_WEIGHT)
    // Tool names inside a description ("installed by fortea_repo_bootstrap")
    // are cross-references, not evidence about which operation is wanted.
    const description = String(def.description || '').replace(/fortea_[a-z_]+/g, ' ')
    for (const token of tokenize(description)) add(token, DESC_WEIGHT)
    return { def, terms }
  })
  const documentFrequency = new Map()
  for (const { terms } of docs) {
    for (const term of terms.keys()) documentFrequency.set(term, (documentFrequency.get(term) || 0) + 1)
  }
  const total = docs.length
  const idf = (term) => Math.log((total + 1) / ((documentFrequency.get(term) || 0) + 1)) + 1
  const vocabulary = [...new Set(docs.flatMap((doc) => [...doc.terms.keys()]))]
  // Name tokens are the ones that can *name* the operation (#96); a word that
  // only appears in prose cannot be the noun an ask is about.
  const nameVocabulary = new Set(docs.flatMap(({ def }) => defNameTokens(def)))
  return { docs, idf, vocabulary, nameVocabulary }
}

/** Raw name tokens of one def: `fortea_pr_merge_status` -> pr, merge, status.
 * Stopwords are kept on purpose: `get` in `pr_get` is the action, not filler. */
function defNameTokens(def) {
  return [...new Set(
    String(def?.name || '')
      .replace(/^fortea_/, '')
      .split('_')
      .filter(Boolean)
      .flatMap((segment) => tokenize(segment).map(stem)),
  )]
}

/**
 * Defs whose whole name the query spells out and whose informative tokens all
 * match. Tokens outside the index vocabulary (numbers, paths, filler) are
 * noise: they cannot match anything, so they must not break eligibility.
 *
 * @param {Array<{def: object, matchedTokens: string[]}>} ranked - ranked rows.
 * @param {string[]} tokens - query tokens.
 * @param {object} index - the search index (vocabulary source).
 * @returns {Array} eligible rows.
 */
function subsetEligible(ranked, tokens, rawTokens, index, typoMap = new Map()) {
  const vocabulary = new Set()
  for (const doc of index.docs) for (const term of doc.terms.keys()) vocabulary.add(term)
  // A bare number ("issue 3") is never evidence of an operation; if a
  // description happens to contain that digit, it must not veto the def the
  // ask actually names (#96: `set labels on issue 3`).
  const informative = tokens.filter((token) => vocabulary.has(token) && !/^\d+$/.test(token))
  const eligible = []
  for (const row of ranked) {
    const nameTokens = defNameTokens(row.def)
    if (!nameTokens.length) continue
    const correctedRaw = rawTokens.map((token) => typoMap.get(token) || token)
    if (!nameTokens.every((token) => correctedRaw.includes(token))) continue
    if (!informative.every((token) => (row.matchedTokens || []).includes(token))) continue
    eligible.push(row)
  }
  return eligible
}

/**
 * #96: the operation that names the noun wins.
 *
 * `set the milestone on issue 4` matches `set` and `issue` in
 * `fortea_issue_set_assignee`'s name — a verb and a domain filler — while
 * `milestone` only appears in `fortea_milestones`'s name. The subset gate
 * rejects the verb-only def (its name also says `assignee`), so the margin
 * gate used to run the wrong tool confidently.
 *
 * This gate fires only when the leading candidate leans on a generic name
 * verb. It then looks at the query's most informative noun: among the names
 * that carry it, only the operation the query spells out completely can be
 * meant. When the leading candidate is that operation it stays; otherwise the
 * spelled-out one is promoted (`set labels on issue 3` is `fortea_labels`, not
 * `label_bootstrap`). Anything less specific (a noun shared by several names,
 * or a query with no noun) falls through to the margin gate.
 *
 * @param {Array<{def: object, matchedTokens: string[]}>} ranked - ranked rows.
 * @param {string[]} tokens - query tokens.
 * @param {object} index - the search index.
 * @param {Map<string, string>} [typoMap] - corrected tokens.
 * @returns {object|null} the single def to trust, or null.
 */
function nameGate(ranked, tokens, index, typoMap = new Map()) {
  const [top] = ranked
  if (!top) return null
  // The defect is a *generic verb* deciding the match; never second-guess a
  // match that already rests on a specific word.
  if (!(top.matchedTokens || []).some((token) => GENERIC_NAME_VERBS.has(token))) return null
  const holders = new Map()
  for (const doc of index.docs) {
    for (const token of defNameTokens(doc.def)) {
      if (!holders.has(token)) holders.set(token, [])
      holders.get(token).push(doc.def)
    }
  }
  const nouns = tokens
    .map((token) => typoMap.get(token) || token)
    .filter((token) => !weakEvidence(token) && holders.has(token))
    .sort((a, b) => index.idf(b) - index.idf(a))
  if (!nouns.length) return null
  const noun = nouns[0]
  // The operation the query spells out completely is the one it means: among
  // the names carrying the noun, pick the single one whose every name token the
  // ask says (`set labels on issue 3` spells `labels`, not `label_bootstrap`).
  const corrected = tokens.map((token) => typoMap.get(token) || token)
  const spelledOut = holders.get(noun)
    .filter((def) => defNameTokens(def).every((token) => corrected.includes(token)))
  if (defNameTokens(top.def).includes(noun)) {
    return spelledOut.length === 1 && spelledOut[0] === top.def ? top.def : null
  }
  if (spelledOut.length !== 1) return null
  const named = spelledOut[0]
  // The noun's owner still has to be a plausible match for the rest of the ask.
  const row = ranked.find((entry) => entry.def === named)
  return row && (row.matchedTokens || []).includes(noun) ? named : null
}

/**
 * Optimal-string-alignment distance (Levenshtein + adjacent transposition),
 * capped: returns a value above `max` as soon as it cannot be within it.
 *
 * @param {string} a - first string.
 * @param {string} b - second string.
 * @param {number} [max=1] - ceiling for "close enough".
 * @returns {number} distance, or `max + 1` when it exceeds the ceiling.
 */
function osaDistance(a, b, max = 1) {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > max) return max + 1
  const rows = a.length + 1
  const cols = b.length + 1
  const d = Array.from({ length: rows }, () => new Array(cols).fill(0))
  for (let i = 0; i < rows; i += 1) d[i][0] = i
  for (let j = 0; j < cols; j += 1) d[0][j] = j
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      }
    }
  }
  return d[a.length][b.length] <= max ? d[a.length][b.length] : max + 1
}

/** Tokens to their vocabulary term when it is one edit away. */
function typoCorrections(tokens, vocabulary) {
  const known = new Set(vocabulary || [])
  const map = new Map()
  for (const token of tokens) {
    // Only a word the index does not know can be a typo. A known token is
    // evidence as it stands, even when this particular def does not use it.
    if (token.length < TYPO_MIN_LEN || known.has(token)) continue
    const term = typoTermFor(vocabulary || [], token)
    if (term && term !== token) map.set(token, term)
  }
  return map
}

/** Shortest vocabulary term within one edit of `token`, or ''. */
function typoTermFor(vocabulary, token) {
  let best = ''
  let bestDistance = 2
  for (const term of vocabulary) {
    if (Math.abs(term.length - token.length) > 1) continue
    const distance = osaDistance(token, term, 1)
    if (distance < bestDistance) {
      best = term
      bestDistance = distance
      if (distance === 1) break
    }
  }
  return best
}

/**
 * The specific noun an ask names: the most informative query token that a
 * def's *name* can carry, ignoring generic verbs and instance words.
 *
 * @param {string[]} tokens - query tokens.
 * @param {object} index - the search index.
 * @returns {string} the focus noun, or '' when the ask names none.
 */
function focusNoun(tokens, index) {
  const nameVocabulary = index.nameVocabulary || new Set()
  let best = ''
  let bestIdf = 0
  for (const token of tokens) {
    if (weakEvidence(token) || !nameVocabulary.has(token)) continue
    const score = index.idf(token)
    if (score > bestIdf) {
      best = token
      bestIdf = score
    }
  }
  return best
}

/**
 * Rank operations for a free-text query.
 *
 * @param {Array<object>} defs - tool defs (name, description, parameters).
 * @param {string} query - what the model said.
 * @param {{limit?: number, index?: object}} [options] - limit, prebuilt index.
 * @returns {Array<{def: object, score: number, matched: number, coverage: number,
 *   matchedTokens: string[]}>}
 */
export function rankOperations(defs, query, options = {}) {
  const { limit = 8 } = options
  const index = options.index || buildSearchIndex(defs)
  const tokens = queryTokens(query)
  if (!tokens.length) return []
  // One-edit typo correction: only for a token that matched nothing, and it
  // takes the corrected term's own weight — a typo of a name token is still a
  // name match, just spelled wrong.
  const typoMatches = options.typoMap || typoCorrections(tokens, index.vocabulary || [])
  // #96: the noun the ask names. A def that does not name it is leaning on
  // whatever else it matched, and a generic verb there proves nothing.
  const focus = focusNoun(tokens, index)
  const ranked = []
  for (const { def, terms } of index.docs) {
    let score = 0
    let matched = 0
    const matchedTokens = []
    const verbContributions = []
    for (const token of tokens) {
      let best = 0
      for (const [term, weight] of terms) {
        if (term === token) best = Math.max(best, weight)
        else if (term.length >= 4 && token.length >= 4 && (term.startsWith(token) || token.startsWith(term))) {
          best = Math.max(best, weight * 0.4)
        }
      }
      if (best === 0 && typoMatches.has(token) && terms.has(typoMatches.get(token))) {
        best = TYPO_WEIGHT
      }
      if (best > 0) {
        const contribution = best * index.idf(token)
        score += contribution
        matched += 1
        matchedTokens.push(token)
        if (GENERIC_NAME_VERBS.has(token)) verbContributions.push({ token, contribution })
      }
    }
    // A generic verb is not evidence about *what* to act on: when the ask
    // names a noun this def does not carry, the verb match contributes nothing
    // (`set the milestone on issue 4` must not rank `issue_set_assignee` on
    // the strength of `set` and `issue`).
    if (focus && !matchedTokens.includes(focus)) {
      for (const { token, contribution } of verbContributions) {
        score -= contribution
        matched -= 1
        matchedTokens.splice(matchedTokens.indexOf(token), 1)
      }
    }
    if (score <= 0) continue
    const coverage = matched / tokens.length
    ranked.push({ def, score: score * (0.7 + 0.3 * coverage), matched, coverage, matchedTokens })
  }
  // On a tie, the shorter name is the more general operation (labels over
  // label_auto, pr_review over pr_reviews); after that, definition order.
  ranked.sort((a, b) => b.score - a.score || a.def.name.length - b.def.name.length)
  return ranked.slice(0, limit)
}

/**
 * Resolve one free-text operation.
 *
 * `options.reserved` are tool names that belong to the surface itself (`gitea`,
 * `fortea_help`). They are not operations: a caller that passes one gets a
 * `reserved` answer instead of a fuzzy guess, which is what #79 was.
 *
 * @param {Array<object>} defs - tool defs.
 * @param {string} query - requested operation (exact name, reserved name, or free text).
 * @param {{limit?: number, index?: object, reserved?: string[]}} [options] - ranking options.
 * @returns {{kind: 'exact'|'reserved'|'confident'|'ambiguous'|'none', name?: string,
 *   def?: object, ranked: Array<{def: object, score: number}>}}
 */
export function resolveQuery(defs, query, options = {}) {
  const raw = String(query || '').trim()
  // 0.10.0 renamed every operation to `fortea_*`; accept the old `gitea_*`
  // names for a migration window instead of failing a saved prompt outright.
  const text = raw.startsWith('gitea_') ? `fortea_${raw.slice('gitea_'.length)}` : raw
  const reserved = Array.isArray(options.reserved) ? options.reserved : []
  if (reserved.includes(text)) return { kind: 'reserved', name: text, ranked: [] }
  const exact = (Array.isArray(defs) ? defs : []).find((def) => def.name === text)
  if (exact) return { kind: 'exact', def: exact, ranked: [{ def: exact, score: Number.POSITIVE_INFINITY }] }

  const index = options.index || buildSearchIndex(defs)
  const tokens = queryTokens(text)
  const typoMap = options.typoMap || typoCorrections(tokens, index.vocabulary || [])
  const limit = options.subsetGate === true ? (Array.isArray(defs) ? defs.length : options.limit) : options.limit
  const ranked = rankOperations(defs, text, { ...options, index, limit, typoMap })
  if (!ranked.length) return { kind: 'none', ranked: [] }

  // #77 research: the words naming one operation's full name is stronger than a
  // score margin. A query that covers every name token of exactly one def, and
  // whose informative tokens all match it, is confident even when a longer
  // sub-operation (pr_merge vs pr_merge_status) shares the same words.
  if (options.subsetGate === true) {
    const eligible = subsetEligible(ranked, tokens, queryTokensRaw(text), index, typoMap)
    if (eligible.length === 1) return { kind: 'confident', def: eligible[0].def, ranked, reason: 'subset' }
    if (eligible.length > 1) return { kind: 'ambiguous', ranked, reason: 'subset-tie' }
  }

  // #96: a generic name verb is not intent. When the leading match leans on
  // one, the operation whose name carries the asked-for noun wins.
  const named = nameGate(ranked, tokens, index, typoMap)
  if (named) {
    const ordered = [ranked.find((row) => row.def === named), ...ranked.filter((row) => row.def !== named)]
    return { kind: 'confident', def: named, ranked: ordered, reason: 'noun' }
  }

  const [top, second] = ranked
  // A match built only from generic words ("gitea", "forgejo", a bare "set" or
  // "add") is not confidence; ask again instead of running an operation nobody
  // named.
  const specific = (top.matchedTokens || []).some((token) => !weakEvidence(token))
  const confident = specific && top.score >= MIN_SCORE && (!second || top.score >= second.score * CONFIDENCE_MARGIN)
  return confident
    ? { kind: 'confident', def: top.def, ranked }
    : { kind: 'ambiguous', ranked }
}

/** One-line summary of a def, capped so a candidate list stays small. */
export function summarizeDef(def, max = 64) {
  const flat = String(def?.description || '').replace(/\s+/g, ' ').trim()
  const cut = flat.length > max ? `${flat.slice(0, max).replace(/\s+\S*$/, '')}…` : flat
  return cut || def?.name || ''
}

/** Render the closest candidates as a compact sentence for the model. */
export function candidateList(ranked, limit = 3) {
  return ranked
    .slice(0, limit)
    .map(({ def }) => `${def.name} (${summarizeDef(def)})`)
    .join('; ')
}

/**
 * The dispatcher description: how to use the search, in a few lines. This is
 * the whole reason the dispatcher exists, so it must never regrow into a
 * catalog — a list of 99 operations in a tool description is the payload the
 * two-tool surface was built to remove. The operation names are reachable
 * through `operation` and `fortea_help` instead.
 *
 * @param {Array<unknown>} defs - `TOOL_DEFS`; only the count is used.
 * @returns {string} tool description.
 */
export function buildFuzzyDescription(defs) {
  const count = Array.isArray(defs) ? defs.length : 0
  return [
    `Gitea/Forgejo for software-development work: issues, pull requests, reviews,`,
    `branches, tags, releases, CI, packages, webhooks, worktrees — ${count} operations,`,
    'all through this tool. They are operations, not separate tools.',
    '',
    'Say what to do in your own words as `operation`; put the arguments in `args`:',
    '  fortea { operation: "list open pull requests", args: { owner: "acme", repo: "web" } }',
    '',
    'The words are matched to one operation and it runs; an exact operation name',
    '(e.g. fortea_pr_merge) resolves too. If nothing matches, or the ask is',
    'ambiguous, the answer lists the closest operations by name — call again with',
    'one of them. `fortea_help` returns one operation\'s description and JSON Schema.',
  ].join('\n')
}
