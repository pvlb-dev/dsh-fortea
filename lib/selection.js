/**
 * Tool selection for the dsh-gitea plugin (#49).
 *
 * Pure module: no DSH imports, no network, no configuration objects. The Host
 * entry and the unit tests both use it, so the preset table can be verified
 * without booting a Harness.
 *
 * Only canonical tool names are listed here. Deprecated aliases are governed by
 * the separate `legacyAliases` flag and are filtered against the selected
 * canonical set in `lib/index.js`, so an alias is never advertised for a tool
 * that is not part of the surface.
 *
 * 0.8.8: the Host is the authority on the accepted preset names and sends them
 * to the settings form (`/dsh-gitea/config` → `presets`), so a stale client
 * bundle can never offer a preset the running Host would reject.
 *
 * Matching rules (mirrored from `dsh-resend-mcp/lib/selection.js`, so operators
 * carry one mental model across plugins):
 * - a non-empty `tools` list replaces the preset;
 * - `*` is the only wildcard, every other character is literal;
 * - `excludeTools` subtracts after the base selection;
 * - patterns that match nothing are reported, never fatal.
 *
 * @module dsh-gitea/selection
 */

/**
 * Canonical tool sets. `core` is the hot path measured in #49 (the 15 tools
 * that carry most of the traffic); the domain presets are disjoint and their
 * union is all 99 canonical tools. `none` registers nothing at all.
 */
export const PRESETS = Object.freeze({
  core: Object.freeze([
    'fortea_issue_create',
    'fortea_labels',
    'fortea_issue_comment',
    'fortea_issue_get',
    'fortea_issue_close',
    'fortea_ci',
    'fortea_issue_list',
    'fortea_wiki',
    'fortea_repo_contents',
    'fortea_branches',
    'fortea_org',
    'fortea_releases',
    'fortea_whoami',
    'fortea_issue_search',
    'fortea_pr_get',
  ]),
  issues: Object.freeze([
    'fortea_issue_create',
    'fortea_issue_list',
    'fortea_issue_get',
    'fortea_issue_comments',
    'fortea_issue_comment',
    'fortea_issue_comment_delete',
    'fortea_issue_close',
    'fortea_issue_update',
    'fortea_issue_search',
    'fortea_issue_set_assignee',
    'fortea_issue_lint',
    'fortea_issue_duplicates',
    'fortea_batch_issue_ops',
    'fortea_issue_flow',
    'fortea_issue_templates',
    'fortea_reactions',
    'fortea_issue_timeline',
    'fortea_labels',
    'fortea_label_bootstrap',
    'fortea_label_auto',
    'fortea_milestones',
    'fortea_issue_to_pr',
  ]),
  prs: Object.freeze([
    'fortea_pr_create',
    'fortea_pr_list',
    'fortea_pr_get',
    'fortea_pr_diff',
    'fortea_pr_comment',
    'fortea_pr_merge',
    'fortea_pr_files',
    'fortea_pr_line_comment',
    'fortea_pr_merge_status',
    'fortea_pr_summary',
    'fortea_pr_impact',
    'fortea_pr_template_check',
    'fortea_pr_policy',
    'fortea_auto_merge',
    'fortea_pr_rebase',
    'fortea_merge_readiness',
    'fortea_pr_stack_status',
    'fortea_pr_stack_rebase',
    'fortea_conflict_analyze',
    'fortea_pr_conflict_resolve',
    'fortea_pr_reviews',
    'fortea_pr_submit_review',
    'fortea_pr_review',
    'fortea_ai_review',
    'fortea_review_inbox',
    'fortea_review_escalate',
    'fortea_suggest_reviewers',
  ]),
  repos: Object.freeze([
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
  ]),
  ops: Object.freeze([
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
    'fortea_worktree_list',
    'fortea_worktree_add',
    'fortea_worktree_use',
    'fortea_worktree_remove',
    'fortea_git_graph',
    'fortea_worktree_gc',
    'fortea_action_card',
    'fortea_releases',
    'fortea_release_plan',
    'fortea_ci',
    'fortea_task_tracker_sync',
    'fortea_memory_brain_sync',
    'fortea_incident_report',
    'fortea_release_assistant',
    'fortea_ci_logs_analyze',
    'fortea_packages_list',
    'fortea_package_get',
    'fortea_package_delete',
    'fortea_package_config',
  ]),
  full: Object.freeze(['*']),
  none: Object.freeze([]),
  // #51 spike: `dispatcher` registers the two meta-tools instead of a set; it
  // resolves to no canonical tools here so the resolver stays total.
  dispatcher: Object.freeze([]),
})

/** Preset names accepted by the Config schema. */
export const PRESET_NAMES = Object.freeze([
  'core',
  'issues',
  'prs',
  'repos',
  'ops',
  'full',
  'none',
  'custom',
  'dispatcher',
])

/**
 * Preset the Config schema uses when the operator has not chosen one.
 *
 * 0.8.9: `dispatcher` is the package default on purpose. It is the only preset
 * that keeps all 99 operations reachable while the always-on tool payload drops
 * from ~64 KB to ~9 KB, and a stable two-tool registry keeps the request
 * prefix cacheable. The measured cost is step count (see the #51 note in
 * README.md): help round trips and argument retries. `preset: full` restores the
 * typed surface in one line, which is the documented escape hatch.
 *
 * This constant is the single place the default is spelled out; the Host schema
 * imports it and the client form mirrors it (the form falls back to the same
 * name for a Host payload without `preset`). `resolveSelection()` deliberately
 * keeps `full` as its own default: a `dispatcher` selection resolves to zero
 * canonical tools, so defaulting the resolver to it would silently empty the
 * surface for a caller that only passes `available`.
 */
export const DEFAULT_PRESET = 'dispatcher'

/**
 * Convert one selection pattern to an anchored regular expression.
 *
 * Only `*` is special; every other character is literal. Tool names are
 * lower-case ASCII, so the pattern stays readable in config comments.
 *
 * @param {string} pattern - tool name or glob such as `fortea_pr_*`.
 * @returns {RegExp} anchored matcher.
 */
export function patternToRegExp(pattern) {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new TypeError('tool selection patterns must be non-empty strings')
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`)
}

/**
 * Test one canonical tool name against one pattern.
 *
 * @param {string} name - canonical tool name.
 * @param {string} pattern - selection pattern.
 * @returns {boolean} true on match.
 */
export function matchPattern(name, pattern) {
  return patternToRegExp(pattern).test(name)
}

/**
 * Resolve the configured selection into concrete canonical tool names.
 *
 * The result preserves the order of `available` (the `TOOL_DEFS` order), which
 * keeps the registered tool prefix stable and makes `preset: full` byte-for-byte
 * identical to the 0.8.4 canonical surface.
 *
 * @param {object} options - selection inputs.
 * @param {string} [options.preset='full'] - preset name.
 * @param {string[]} [options.tools=[]] - explicit allowlist patterns.
 * @param {string[]} [options.excludeTools=[]] - subtractive patterns.
 * @param {string[]} [options.available=[]] - all canonical tool names.
 * @returns {{
 *   selected: string[],
 *   patterns: string[],
 *   missingPatterns: string[],
 *   missingExcludePatterns: string[],
 *   preset: string,
 * }} selection result.
 */
export function resolveSelection({
  preset = 'full',
  tools = [],
  excludeTools = [],
  available = [],
} = {}) {
  if (!PRESET_NAMES.includes(preset)) {
    throw new TypeError(`unknown Gitea tool preset "${preset}" (expected: ${PRESET_NAMES.join(', ')})`)
  }
  const names = [...available].filter((name) => typeof name === 'string' && name.length > 0)
  const explicit = Array.isArray(tools) ? tools.filter((t) => typeof t === 'string' && t.length > 0) : []
  if (preset === 'custom' && explicit.length === 0) {
    throw new TypeError('Gitea tool preset "custom" requires a non-empty `tools` list')
  }
  const patterns = explicit.length > 0 ? [...explicit] : [...(PRESETS[preset] ?? PRESETS.full)]
  const allowed = new Set()
  const missingPatterns = []
  for (const pattern of patterns) {
    const matcher = patternToRegExp(pattern)
    let matched = false
    for (const name of names) {
      if (matcher.test(name)) {
        allowed.add(name)
        matched = true
      }
    }
    if (!matched) missingPatterns.push(pattern)
  }
  const excludeList = Array.isArray(excludeTools)
    ? excludeTools.filter((t) => typeof t === 'string' && t.length > 0)
    : []
  const missingExcludePatterns = []
  for (const pattern of excludeList) {
    const matcher = patternToRegExp(pattern)
    let matched = false
    for (const name of names) {
      if (matcher.test(name)) {
        allowed.delete(name)
        matched = true
      }
    }
    if (!matched) missingExcludePatterns.push(pattern)
  }
  // Preserve the definition order (see above): no sort, so `full` is unchanged.
  const selected = names.filter((name) => allowed.has(name))
  return { selected, patterns, missingPatterns, missingExcludePatterns, preset }
}

/**
 * Pick the deprecated aliases that belong to a selected surface.
 *
 * An alias is only advertised when its canonical target is part of the
 * selection, so a narrowed preset never resurrects a capability it excluded.
 * Dispatch is independent of this (see `runHandler`): a stale session that
 * calls an unadvertised alias still resolves.
 *
 * @param {string[]} selected - selected canonical tool names.
 * @param {Record<string, [string, string]>} legacyMap - `LEGACY_MAP`.
 * @returns {string[]} alias names to advertise, in LEGACY_MAP order.
 */
export function aliasesForSelection(selected, legacyMap) {
  const canonical = new Set(Array.isArray(selected) ? selected : [])
  const aliases = []
  for (const [legacyName, entry] of Object.entries(legacyMap || {})) {
    const target = Array.isArray(entry) ? entry[0] : undefined
    if (typeof target === 'string' && canonical.has(target)) aliases.push(legacyName)
  }
  return aliases
}

/**
 * Render the one-line, model-facing summary of an active surface.
 *
 * @param {object} state - selection state from the Host entry.
 * @returns {string} summary such as `core — 15 of 99 canonical tools`.
 */
export function describeSelection(state = {}) {
  const preset = state.preset || 'full'
  const count = Array.isArray(state.selected) ? state.selected.length : 0
  const total = typeof state.availableCount === 'number' ? state.availableCount : 99
  const parts = [`${preset} — ${count} of ${total} canonical tools`]
  if (state.legacyAliases) parts.push(`${state.aliasCount || 0} deprecated aliases`)
  return parts.join(', ')
}
