// How far the pay of an epoch may be from its pots before we call it wrong: worst case over every report in evidence/.
// usage: node scripts/pay-tolerance.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { payOff } from './pay-off.ts'

const files = readdirSync('evidence').filter((f) => /^what-if-\d+\.json$/.test(f))
const rows = files.flatMap((f) =>
  JSON.parse(readFileSync(`evidence/${f}`, 'utf8')).runs.flatMap(({ report: r }) =>
    r
      ? [
          {
            netuid: r.netuid,
            block: r.epochBlock,
            change: r.change.text,
            worst: Math.max(...payOff(r).map(Math.abs)),
          },
        ]
      : [],
  ),
)
const worst = Math.max(...rows.map((r) => r.worst))
writeFileSync(
  'evidence/pay-tolerance.json',
  `${JSON.stringify({ tolerance: 0.000001, worst, rows }, null, 1)}\n`,
)
console.log({ reports: rows.length, worst })
