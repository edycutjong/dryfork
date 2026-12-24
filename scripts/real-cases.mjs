// The sentence "N of M real changes came out equal" in a report is counted here from the evidence, never typed.
// usage: node scripts/real-cases.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const counts = {}
const count = (id, equal) => {
  counts[id] ??= { cases: 0, equal: 0 }
  counts[id].cases++
  if (equal) counts[id].equal++
}
const lines = readFileSync('evidence/proof.jsonl', 'utf8').split('\n').filter(Boolean)
const rows = lines.map((l) => JSON.parse(l)).filter((r) => (r.set === 'C' || r.set === 'M') && r.realChange)
for (const r of rows) {
  // a change that made no difference proves nothing about the changed side
  if (!r.realChange.changedEntries) continue
  const [name, value] = r.realChange.text.replace('--set ', '').split('=')
  count(name === 'epoch_consensus' ? `${name}=${value}` : name, r.verdict.startsWith('equal'))
}
if (existsSync('evidence/split-check.json')) {
  const { summary } = JSON.parse(readFileSync('evidence/split-check.json', 'utf8'))
  counts.split = {
    cases: summary.scored,
    equal: summary.withinOnePercent,
    worstPercent: summary.worst.percent,
  }
}
const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)))
writeFileSync('core/src/real-cases.json', `${JSON.stringify(sorted, null, 2)}\n`)
console.log(sorted)

// the answers the page starts from were written with the counts of their day: only those sentences are renewed
const { parseChange } = await import('../core/src/change.ts')
const { realCases } = await import('../core/src/real-cases.ts')
for (const netuid of [114, 44, 80, 13]) {
  const file = `web/public/data/${netuid}/reports.json`
  const text = readFileSync(file, 'utf8')
  const answered = JSON.parse(text).runs.filter((r) => r.report?.change.realCase)
  let at = 0
  const again = text.replace(/"realCase":\s*\{[^{}]*\}/g, (old) => {
    const now = realCases(parseChange(answered[at++].text))
    const same = JSON.stringify(JSON.parse(`{${old}}`).realCase) === JSON.stringify(now)
    return same ? old : `"realCase": ${JSON.stringify(now)}`
  })
  if (at !== answered.length) throw new Error(`${file}: ${at} sentences for ${answered.length} answers`)
  if (again !== text) writeFileSync(file, again)
}
