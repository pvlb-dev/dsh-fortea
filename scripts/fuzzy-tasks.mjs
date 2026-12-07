/**
 * #77 spike: golden tasks for the fuzzy dispatcher.
 *
 * Each `ask` is phrased the way a small model would restate a user request:
 * short, imperative, no operation names. `expect: null` means the ask is not a
 * Gitea operation and the matcher must not answer confidently.
 *
 * Keep this list honest: add the asks that actually failed, not the ones that
 * already pass.
 */
export const TASKS = [
  { ask: 'list the open pull requests in acme/web', expect: 'fortea_pr_list' },
  { ask: 'close issue 42 in acme/web', expect: 'fortea_issue_close' },
  { ask: 'comment on PR 17: looks good', expect: 'fortea_pr_comment' },
  { ask: 'who am I on the forge', expect: 'fortea_whoami' },
  { ask: 'show me issue 8', expect: 'fortea_issue_get' },
  { ask: 'file a bug about the login timeout', expect: 'fortea_issue_create' },
  { ask: 'what changed in PR 12', expect: 'fortea_pr_diff' },
  { ask: 'is PR 9 mergeable', expect: 'fortea_pr_merge_status' },
  { ask: 'merge PR 9', expect: 'fortea_pr_merge' },
  { ask: 'list the branches', expect: 'fortea_branches' },
  { ask: 'create a tag v0.9.0', expect: 'fortea_tags' },
  { ask: 'show README.md', expect: 'fortea_repo_contents' },
  { ask: 'recent commits on master', expect: 'fortea_repo_commits' },
  { ask: 'compare main and feature/x', expect: 'fortea_repo_compare' },
  { ask: 'what CI runs failed', expect: 'fortea_ci' },
  { ask: 'why did CI fail', expect: 'fortea_ci_logs_analyze' },
  { ask: 'plan the release notes for 0.9.0', expect: 'fortea_release_plan' },
  { ask: 'list labels', expect: 'fortea_labels' },
  { ask: 'add label bug to issue 5', expect: 'fortea_labels' },
  { ask: 'search issues about timeout', expect: 'fortea_issue_search' },
  { ask: 'find the code that reads the token', expect: 'fortea_code_search' },
  { ask: 'list packages', expect: 'fortea_packages_list' },
  { ask: 'delete package version 1.2.3', expect: 'fortea_package_delete' },
  { ask: 'set branch protection on master', expect: 'fortea_branch_protection_set' },
  { ask: 'security audit', expect: 'fortea_security_audit' },
  { ask: 'create a worktree for issue 42', expect: 'fortea_worktree_add' },
  { ask: 'show the git graph', expect: 'fortea_git_graph' },
  { ask: 'review this PR', expect: 'fortea_pr_review' },
  { ask: 'approve PR 7', expect: 'fortea_pr_submit_review' },
  { ask: 'notification inbox', expect: 'fortea_notifications' },
  { ask: 'wiki page about deployment', expect: 'fortea_wiki' },
  { ask: 'repo health', expect: 'fortea_project_health' },
  { ask: 'triage digest', expect: 'fortea_triage_digest' },
  { ask: 'create repo from template', expect: 'fortea_repo_bootstrap' },
  { ask: 'sync memory brain', expect: 'fortea_memory_brain_sync' },
  { ask: 'create an issue from this crash log', expect: 'fortea_incident_report' },
  { ask: 'cut release 0.9.0', expect: 'fortea_releases' },
  { ask: 'remove the worktree', expect: 'fortea_worktree_remove' },
  { ask: 'milestones', expect: 'fortea_milestones' },
  { ask: 'duplicate issues', expect: 'fortea_issue_duplicates' },
  { ask: 'bootstrap the house labels', expect: 'fortea_label_bootstrap' },
  { ask: 'org members', expect: 'fortea_org' },
  { ask: 'mirror status', expect: 'fortea_mirror_sync_status' },
  { ask: 'deploy keys', expect: 'fortea_deploy_keys' },
  { ask: 'webhook sandbox', expect: 'fortea_webhook_sandbox' },
  { ask: 'line comment with a suggestion', expect: 'fortea_pr_line_comment' },
  { ask: 'rebase the PR onto main', expect: 'fortea_pr_rebase' },
  { ask: 'stack status', expect: 'fortea_pr_stack_status' },
  { ask: 'book a flight to Rome', expect: null },
  { ask: 'write a haiku about the sea', expect: null },
]

/**
 * Held-out phrasings, written after the keyword map was tuned. Reported
 * separately: a number that only holds on the development set is not evidence.
 */
export const HOLDOUT = [
  { ask: 'open a PR from feature/login to main', expect: 'fortea_pr_create' },
  { ask: 'squash merge pull request 3', expect: 'fortea_pr_merge' },
  { ask: 'list all milestones', expect: 'fortea_milestones' },
  { ask: 'remove label bug from issue 9', expect: 'fortea_labels' },
  { ask: 'get the diff between v0.8.9 and master', expect: 'fortea_repo_compare' },
  { ask: 'show the file lib/index.js at HEAD', expect: 'fortea_repo_contents' },
  { ask: 'rerun the failed job', expect: 'fortea_ci' },
  { ask: 'change the issue title', expect: 'fortea_issue_update' },
  { ask: 'assign issue 12 to alice', expect: 'fortea_issue_set_assignee' },
  { ask: 'add a reaction to issue 4', expect: 'fortea_reactions' },
  { ask: 'delete the branch old-stuff', expect: 'fortea_branches' },
  { ask: 'list my unread notifications', expect: 'fortea_notifications' },
  { ask: 'scaffold a new repo', expect: 'fortea_repo_bootstrap' },
  { ask: 'what forge is this', expect: 'fortea_flavor' },
  { ask: 'repo analytics', expect: 'fortea_repo_analytics' },
  { ask: 'list deploy keys', expect: 'fortea_deploy_keys' },
]

/**
 * Adversarial asks: the noise a real session carries (numbers, paths, plural
 * forms) plus typos and non-Gitea asks. Typos are expected to miss until a
 * similarity fallback exists; they are here to measure that gap, not to pass.
 */
const adversarial = [
  { ask: 'get issue #17', expect: 'fortea_issue_get' },
  { ask: 'show the file src/app.js at HEAD', expect: 'fortea_repo_contents' },
  { ask: 'merge pull request 42 from alice/fix', expect: 'fortea_pr_merge' },
  { ask: 'list the open PRs (not drafts)', expect: 'fortea_pr_list' },
  { ask: 'is PR #9 mergeable?', expect: 'fortea_pr_merge_status' },
  { ask: 'open a new PR for branch feature/x', expect: 'fortea_pr_create' },
  { ask: 'list reviews on PR 5', expect: 'fortea_pr_reviews' },
  { ask: 'show me the labels of issue 3', expect: 'fortea_labels' },
  { ask: 'write a poem about the sea', expect: null },
  { ask: 'book a flight to Rome', expect: null },
  { ask: 'send an email to alice', expect: null },
  { ask: 'what is the weather in Vienna', expect: null },
  { ask: 'dispatch an email', expect: null },
  // #98: Gitea "workflow" is Actions. These must reach the CI operation and
  // not the issue-planning flow.
  { ask: 'workflow', expect: 'fortea_ci' },
  { ask: 'dispatch a workflow run on a branch', expect: 'fortea_ci' },
  // #96: a generic name verb (`set`, `get`) must not decide the ask. The noun
  // names the operation; a repository on its own names none of them.
  { ask: 'set the milestone on issue 4', expect: 'fortea_milestones' },
  { ask: 'set labels on issue 3', expect: 'fortea_labels' },
  { ask: 'get the repository', expect: 'fortea_repo_get' },
]

export const ADVERSARIAL = adversarial

/**
 * Typos: one edit away from a vocabulary term. Longer tokens only (the typo
 * fallback ignores shorter ones as noise), and measured as their own set so a
 * miss here does not distort the noise metrics.
 */
export const TYPOS = [
  { ask: 'commnt on PR 17', expect: 'fortea_pr_comment' },
  { ask: 'dploy keys', expect: 'fortea_deploy_keys' },
  { ask: 'merg PR 9', expect: 'fortea_pr_merge' },
  { ask: 'clos issue 42', expect: 'fortea_issue_close' },
  { ask: 'list lables', expect: 'fortea_labels' },
  { ask: 'notificatons', expect: 'fortea_notifications' },
  { ask: 'rebase onto main', expect: 'fortea_pr_rebase' },
]
