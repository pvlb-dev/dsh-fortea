#!/usr/bin/env node
/**
 * #77: offline evaluation of the dispatcher's operation search.
 *
 *   node scripts/fuzzy-eval.mjs [--verbose]
 *
 * No model, no network: it measures the part that can be measured
 * deterministically — whether the matcher ranks the intended operation first,
 * and, separately, whether the confidence gate would actually run it instead of
 * asking back. The two differ: a tie ranks #1 correctly but resolves as
 * ambiguous. `resolved@1` is the metric the dispatcher pays for in turns, so it
 * is reported next to ranked recall.
 *
 * The default matcher is the subset gate (see resolveQuery); the score-margin
 * gate is kept as the opt-out comparison. Both are reported.
 */
import { TOOL_DEFS } from '../lib/tool-defs.js'
import { buildFuzzyDescription, rankOperations, resolveQuery, summarizeDef } from '../lib/fuzzy-search.js'
import { ADVERSARIAL, HOLDOUT, TASKS, TYPOS } from './fuzzy-tasks.mjs'

const verbose = process.argv.includes('--verbose')

/**
 * Recorded size of the #51 catalog description (96 lines, one per operation)
 * that the search replaced. Kept as a constant because the builder is gone on
 * purpose — a regenerated catalog would be the regression this number guards.
 */
const LEGACY_CATALOG_BYTES = 8804
const description = buildFuzzyDescription(TOOL_DEFS)

const MODES = [
  { name: 'subset gate (default)', options: { subsetGate: true } },
  { name: 'margin gate (opt-out)', options: {} },
]

const evaluate = (tasks, options) => tasks.map((task) => {
  const resolution = resolveQuery(TOOL_DEFS, task.ask, options)
  const ranked = resolution.ranked.length ? resolution.ranked : rankOperations(TOOL_DEFS, task.ask, { limit: 3 })
  const names = ranked.slice(0, 3).map(({ def }) => def.name)
  const top = names[0] || null
  if (task.expect) {
    return {
      task,
      resolution,
      names,
      top,
      hit1: top === task.expect,
      hit3: names.includes(task.expect),
      resolved: resolution.kind === 'confident' && resolution.def?.name === task.expect,
      asked: resolution.kind === 'ambiguous' && top === task.expect,
      wrong: resolution.kind === 'confident' && resolution.def?.name !== task.expect,
    }
  }
  // A negative ask must not resolve to an operation.
  const notConfident = resolution.kind !== 'confident'
  return { task, resolution, names, top, hit1: notConfident, hit3: notConfident, resolved: notConfident, asked: false, wrong: !notConfident }
})

const summarize = (rows) => {
  const expected = rows.filter((row) => row.task.expect)
  const negatives = rows.filter((row) => !row.task.expect)
  const rate = (n, d) => (d === 0 ? 1 : n / d)
  const count = (predicate) => expected.filter(predicate).length
  return {
    expected,
    negatives,
    recall1: rate(count((row) => row.hit1), expected.length),
    recall3: rate(count((row) => row.hit3), expected.length),
    resolved1: rate(count((row) => row.resolved), expected.length),
    asked1: rate(count((row) => row.asked), expected.length),
    wrong: count((row) => row.wrong),
    negativesOk: rate(negatives.filter((row) => row.hit3).length, negatives.length),
  }
}

console.log(`dispatcher search — ${TOOL_DEFS.length} operations`)
const descriptionBytes = Buffer.byteLength(description)
console.log(`description: ${LEGACY_CATALOG_BYTES.toLocaleString('en-US')} B (recorded #51 catalog) -> ${descriptionBytes} B `
  + `(${Math.round((1 - descriptionBytes / LEGACY_CATALOG_BYTES) * 100)} % smaller)`)

const results = []
for (const mode of MODES) {
  const dev = summarize(evaluate(TASKS, mode.options))
  const held = summarize(evaluate(HOLDOUT, mode.options))
  const adversarial = summarize(evaluate(ADVERSARIAL, mode.options))
  const typos = summarize(evaluate(TYPOS, mode.options))
  results.push({ mode, dev, held, adversarial, typos })
  const fmt = (s) => `rank@1 ${(s.recall1 * 100).toFixed(1)} % · resolved@1 ${(s.resolved1 * 100).toFixed(1)} % `
    + `· asked@1 ${(s.asked1 * 100).toFixed(1)} % · confident-wrong ${s.wrong}`
  console.log(`\n${mode.name}`)
  console.log(`  dev (${TASKS.length}):       ${fmt(dev)}`)
  console.log(`  holdout (${HOLDOUT.length}):   ${fmt(held)}`)
  console.log(`  adversarial (${ADVERSARIAL.length}): ${fmt(adversarial)}`
    + ` · no-match ${(adversarial.negativesOk * 100).toFixed(0)} %`)
  console.log(`  typos (${TYPOS.length}):       ${fmt(typos)}`)
}

console.log()
const allRows = results.flatMap(({ mode, dev, held, adversarial, typos }) => [dev, held, adversarial, typos]
  .flatMap((summary) => summary.expected.map((row) => ({ mode: mode.name, row }))))
for (const { mode, row } of allRows) {
  if (row.hit3) continue
  const expectedLabel = row.task.expect || '(no match)'
  console.log(`MISS  [${mode}] ${row.task.ask}\n      want ${expectedLabel}, got ${row.names.join(', ') || 'nothing'}`)
}

if (verbose) {
  for (const { mode, dev, held, adversarial, typos } of results) {
    console.log(`\nAll tasks — ${mode.name}:`)
    for (const row of [...dev.expected, ...held.expected, ...adversarial.expected, ...typos.expected]) {
      const mark = row.resolved ? 'ok  ' : row.asked ? 'ask ' : row.hit3 ? 'top3' : 'MISS'
      const want = row.task.expect || '(no match)'
      console.log(`${mark}  ${row.task.ask}  ->  ${row.resolution.kind} ${row.resolution.def?.name || row.top || 'none'}  [want ${want}]`)
    }
    for (const row of [...dev.negatives, ...held.negatives, ...adversarial.negatives]) {
      console.log(`neg   ${row.task.ask}  ->  ${row.resolution.kind} (must not be confident)`)
    }
    console.log('\nTop candidates for the negatives:')
    for (const row of adversarial.negatives) {
      const names = row.names.map((name) => `${name} (${summarizeDef(TOOL_DEFS.find((def) => def.name === name))})`)
      console.log(`  ${row.task.ask}: ${names.join(', ') || 'none'}`)
    }
  }
}

const shipped = results[0]
process.exitCode = Math.min(shipped.dev.recall3, shipped.held.recall3) >= 0.9
  && Math.min(shipped.dev.negativesOk, shipped.held.negativesOk) >= 0.9 ? 0 : 1
