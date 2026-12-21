import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildFuzzyDescription,
  candidateList,
  rankOperations,
  resolveQuery,
  summarizeDef,
} from '../lib/fuzzy-search.js'
import { TOOL_DEFS } from '../lib/tool-defs.js'
import { HOLDOUT, TASKS } from '../scripts/fuzzy-tasks.mjs'

// `apply` needs the DSH peer packages, which a clean CI install does not have
// (see AGENTS.md). The matcher tests below never need it; only the boot-level
// assertions do.
let apply = null
let parseConfig = null
let skipReason = false
try {
  ({ apply, parseConfig } = await import('../lib/index.js'))
} catch (err) {
  if (err?.code !== 'ERR_MODULE_NOT_FOUND') throw err
  skipReason = `DSH peer packages are not installed here (${err.message.split('\n')[0]})`
}
const bootTest = (name, fn) => test(name, { skip: skipReason }, fn)

function fakeContext() {
  const definitions = []
  const ctx = {
    tools: {
      register(definition) {
        definitions.push(definition)
        return () => {
          const index = definitions.indexOf(definition)
          if (index >= 0) definitions.splice(index, 1)
        }
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    on() { return () => {} },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    get() { return undefined },
    inject(_deps, fn) { fn(ctx) },
    provide() {},
    webServer: { register() { return () => {} } },
    credentials: { describe: async () => ({ configured: false }) },
    execFile: async () => ({ stdout: '', stderr: '' }),
  }
  return { ctx, definitions }
}

const boot = (config = {}) => {
  const { ctx, definitions } = fakeContext()
  apply(ctx, { baseUrl: 'https://example.test', tokenEnv: 'GITEA_TOKEN', ...config })
  return definitions
}

test('the dispatcher description drops the 96-line catalog (#77)', () => {
  const description = buildFuzzyDescription(TOOL_DEFS)
  assert.ok(Buffer.byteLength(description) < 1024, `dispatcher description ${Buffer.byteLength(description)} B`)
  for (const def of TOOL_DEFS) {
    assert.ok(!description.includes(`${def.name} — `), `description must not catalog ${def.name}`)
  }
  assert.match(description, /own words/)
})

test('the surface\'s own tool names are diagnosed, not matched (#79)', () => {
  const reserved = ['fortea', 'fortea_help']
  for (const name of reserved) {
    const resolution = resolveQuery(TOOL_DEFS, name, { reserved })
    assert.equal(resolution.kind, 'reserved', name)
    assert.equal(resolution.name, name)
  }
  // Reserved names are only reserved for the surface that owns them.
  const asText = resolveQuery(TOOL_DEFS, 'fortea_help')
  assert.notEqual(asText.kind, 'confident')
})

test('a generic word alone is not confidence (#79)', () => {
  for (const ask of ['gitea', 'forgejo', 'git', 'gitea forgejo']) {
    assert.notEqual(resolveQuery(TOOL_DEFS, ask).kind, 'confident', ask)
  }
  // ...but a generic word next to a real one still resolves.
  assert.equal(resolveQuery(TOOL_DEFS, 'gitea whoami').kind, 'confident')
  assert.equal(resolveQuery(TOOL_DEFS, 'gitea whoami').def.name, 'fortea_whoami')
})

bootTest('the fuzzy subset gate is on by default and can be turned off', () => {
  // parseConfig needs the DSH peers, like the other boot-level checks.
  assert.equal(parseConfig({}).fuzzySubsetGate, true)
  assert.equal(parseConfig({ fuzzySubsetGate: false }).fuzzySubsetGate, false)
})

test('the subset gate resolves a fully named operation over a longer sub-op (#77 research)', () => {
  const cases = [
    ['merge PR 9', 'fortea_pr_merge'],
    ['comment on PR 17: looks good', 'fortea_pr_comment'],
    ['notification inbox', 'fortea_notifications'],
  ]
  for (const [ask, expected] of cases) {
    assert.equal(resolveQuery(TOOL_DEFS, ask).kind, 'ambiguous', `${ask} is ambiguous without the gate`)
    const gated = resolveQuery(TOOL_DEFS, ask, { subsetGate: true })
    assert.equal(gated.kind, 'confident', ask)
    assert.equal(gated.def.name, expected)
  }
})

test('the subset gate keeps name tokens that are stopwords in a query (#77 research)', () => {
  // `get` is filler in English, but it is the action in pr_get/issue_get.
  const gated = resolveQuery(TOOL_DEFS, 'get issue #17', { subsetGate: true })
  assert.equal(gated.kind, 'confident')
  assert.equal(gated.def.name, 'fortea_issue_get')
})

test('the subset gate stays ambiguous when two operations are fully named (#77 research)', () => {
  const gated = resolveQuery(TOOL_DEFS, 'review this PR', { subsetGate: true })
  assert.equal(gated.kind, 'ambiguous')
})

test('the subset gate does not make unrelated asks confident (#77 research)', () => {
  for (const ask of ['book a flight to Rome', 'write a poem about the sea', 'send an email to alice']) {
    assert.notEqual(resolveQuery(TOOL_DEFS, ask, { subsetGate: true }).kind, 'confident', ask)
  }
})

test('a one-edit typo resolves with the subset gate (#77 research)', () => {
  const cases = [
    ['commnt on PR 17', 'fortea_pr_comment'],
    ['dploy keys', 'fortea_deploy_keys'],
    ['notificatons', 'fortea_notifications'],
  ]
  for (const [ask, expected] of cases) {
    const gated = resolveQuery(TOOL_DEFS, ask, { subsetGate: true })
    assert.equal(gated.kind, 'confident', ask)
    assert.equal(gated.def.name, expected)
  }
})

test('the typo fallback ignores short words and unrelated asks (#77 research)', () => {
  for (const ask of ['book a flight to Rome', 'send an email to alice', 'what is the weather in Vienna']) {
    assert.notEqual(resolveQuery(TOOL_DEFS, ask, { subsetGate: true }).kind, 'confident', ask)
  }
})

test('#98: a Gitea workflow ask reaches CI, not the issue-planning flow', () => {
  for (const ask of ['workflow', 'dispatch a workflow run on a branch', 'fortea_workflow_dispatch']) {
    const gated = resolveQuery(TOOL_DEFS, ask, { subsetGate: true })
    assert.equal(gated.kind, 'confident', ask)
    assert.equal(gated.def.name, 'fortea_ci', ask)
  }
  // The planning operation keeps its own words.
  assert.equal(resolveQuery(TOOL_DEFS, 'issue flow', { subsetGate: true }).def.name, 'fortea_issue_flow')
  // And the synonym did not turn unrelated asks into CI.
  assert.notEqual(resolveQuery(TOOL_DEFS, 'dispatch an email', { subsetGate: true }).kind, 'confident')
})

test('#96: a generic name verb does not decide a triage ask', () => {
  for (const options of [{}, { subsetGate: true }]) {
    // `set` is a name token of issue_set_assignee, but the ask names the
    // milestone (and the label), so the noun's operation is the answer.
    const milestone = resolveQuery(TOOL_DEFS, 'set the milestone on issue 4', options)
    assert.equal(milestone.kind, 'confident')
    assert.equal(milestone.def.name, 'fortea_milestones')
    assert.notEqual(milestone.def.name, 'fortea_issue_set_assignee')
    const labels = resolveQuery(TOOL_DEFS, 'set labels on issue 3', options)
    assert.equal(labels.kind, 'confident')
    assert.equal(labels.def.name, 'fortea_labels')
  }
  // A bare generic verb proves no operation.
  for (const ask of ['add', 'run']) {
    assert.notEqual(resolveQuery(TOOL_DEFS, ask).kind, 'confident', ask)
  }
  // #93/#94: these used to be unnamed; the operations exist now, so the noun
  // wins and the generic verb does not leak into assignee.
  for (const [ask, expected] of [['get the repository', 'fortea_repo_get'], ['repo settings', 'fortea_repo_update']]) {
    const gated = resolveQuery(TOOL_DEFS, ask, { subsetGate: true })
    assert.equal(gated.kind, 'confident', ask)
    assert.equal(gated.def.name, expected)
  }
  // The precision gate must not cost the asks that already worked.
  assert.equal(resolveQuery(TOOL_DEFS, 'rerun the failed job').def.name, 'fortea_ci')
  assert.equal(resolveQuery(TOOL_DEFS, 'file a bug about the login timeout').def.name, 'fortea_issue_create')
})

test('the pre-0.10 `gitea_*` names still resolve (migration window)', () => {
  const legacy = resolveQuery(TOOL_DEFS, 'gitea_pr_merge')
  assert.equal(legacy.kind, 'exact')
  assert.equal(legacy.def.name, 'fortea_pr_merge')
  const viaHelp = resolveQuery(TOOL_DEFS, 'gitea_issue_list')
  assert.equal(viaHelp.def.name, 'fortea_issue_list')
})

test('exact operation names still resolve first', () => {
  const resolution = resolveQuery(TOOL_DEFS, 'fortea_pr_get')
  assert.equal(resolution.kind, 'exact')
  assert.equal(resolution.def.name, 'fortea_pr_get')
})

test('free text resolves to one operation', () => {
  const cases = [
    ['close issue 42 in acme/web', 'fortea_issue_close'],
    ['list open pull requests', 'fortea_pr_list'],
    ['is PR 9 mergeable', 'fortea_pr_merge_status'],
    ['why did CI fail', 'fortea_ci_logs_analyze'],
    ['show README.md', 'fortea_repo_contents'],
  ]
  for (const [ask, expected] of cases) {
    const resolution = resolveQuery(TOOL_DEFS, ask)
    assert.equal(resolution.kind, 'confident', `${ask} should be confident`)
    assert.equal(resolution.def.name, expected, ask)
  }
})

test('ambiguous asks return candidates instead of a guess', () => {
  const resolution = resolveQuery(TOOL_DEFS, 'merge')
  assert.notEqual(resolution.kind, 'confident')
  const names = resolution.ranked.map(({ def }) => def.name)
  assert.ok(names.includes('fortea_pr_merge'), `candidates: ${names.join(', ')}`)
  const list = candidateList(resolution.ranked)
  assert.match(list, /fortea_pr_merge \(/)
})

test('unrelated asks do not resolve confidently', () => {
  for (const ask of ['book a flight to Rome', 'write a haiku about the sea', 'what is the weather']) {
    const resolution = resolveQuery(TOOL_DEFS, ask)
    assert.notEqual(resolution.kind, 'confident', ask)
  }
})

test('an empty or non-string operation resolves to nothing', () => {
  for (const value of ['', '   ', null, undefined, 42]) {
    assert.equal(resolveQuery(TOOL_DEFS, value).kind, 'none')
  }
})

test('ranking is deterministic and capped', () => {
  const first = rankOperations(TOOL_DEFS, 'list pull requests', { limit: 4 })
  const second = rankOperations(TOOL_DEFS, 'list pull requests', { limit: 4 })
  assert.deepEqual(first.map((row) => row.def.name), second.map((row) => row.def.name))
  assert.equal(first.length, 4)
  assert.equal(first[0].def.name, 'fortea_pr_list')
})

test('summaries stay short enough for a candidate list', () => {
  const def = TOOL_DEFS.find((entry) => entry.name === 'fortea_pr_merge')
  const summary = summarizeDef(def)
  assert.ok(summary.length <= 65)
  assert.ok(!summary.includes('\n'))
})

test('golden set: dev and holdout recall stay high (#77)', () => {
  const evaluate = (tasks) => {
    let top1 = 0
    let top3 = 0
    let negatives = 0
    let negativesOk = 0
    for (const task of tasks) {
      const resolution = resolveQuery(TOOL_DEFS, task.ask)
      const names = resolution.ranked.slice(0, 3).map(({ def }) => def.name)
      if (task.expect) {
        if (names[0] === task.expect) top1 += 1
        if (names.includes(task.expect)) top3 += 1
      } else {
        negatives += 1
        if (resolution.kind !== 'confident') negativesOk += 1
      }
    }
    const expected = tasks.length - negatives
    return { top1: top1 / expected, top3: top3 / expected, negativesOk: negatives ? negativesOk / negatives : 1 }
  }
  const dev = evaluate(TASKS)
  const held = evaluate(HOLDOUT)
  assert.ok(dev.top1 >= 0.9, `dev recall@1 ${dev.top1}`)
  assert.ok(dev.top3 >= 0.95, `dev recall@3 ${dev.top3}`)
  assert.equal(dev.negativesOk, 1)
  assert.ok(held.top1 >= 0.9, `holdout recall@1 ${held.top1}`)
  assert.ok(held.top3 >= 0.95, `holdout recall@3 ${held.top3}`)
})

bootTest('the dispatcher ships the short search description (#77)', () => {
  const definition = boot({ preset: 'dispatcher' }).find((def) => def.name === 'fortea')
  assert.ok(definition, 'the dispatcher registers')
  assert.ok(Buffer.byteLength(definition.description) < 1024, `description ${Buffer.byteLength(definition.description)} B`)
  assert.ok(!definition.description.includes('fortea_issue_list — '))
  assert.match(definition.description, /own words/)
})

bootTest('the dispatcher refuses a tool name as an operation (#79)', async () => {
  const definition = boot({ preset: 'dispatcher' }).find((def) => def.name === 'fortea')
  assert.ok(definition)
  const help = await definition.execute({ operation: 'fortea_help' }, {})
  assert.equal(help.ok, false)
  assert.match(help.error, /is a tool, not an operation/)
  assert.match(help.error, /fortea_help \{ operation: "<exact name>" \}/)
  const self = await definition.execute({ operation: 'fortea' }, {})
  assert.equal(self.ok, false)
  assert.match(self.error, /fortea \{ operation: "<what to do>"/)
})

bootTest('the render resolves a free-text operation for the formatter (#77)', () => {
  const definition = boot({ preset: 'dispatcher' }).find((def) => def.name === 'fortea')
  assert.ok(definition)
  const out = definition.output.render(
    { operation: 'reply on pull request 64', args: { number: 64, body: 'hi' } },
    { ok: true, data: { id: 7, user: { login: 'dsh' } } },
  )
  assert.equal(out[0].text, 'Comment posted on PR #64 (comment #7) by @dsh.')
})
