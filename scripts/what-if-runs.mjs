// The questions of the product's own list, asked about one subnet's newest finished epoch, in their fixed order.
// Everything that comes out is kept, refusals and "no slot moved" too. usage: node scripts/what-if-runs.mjs <netuid> [block]
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { DiskCache } from '../core/src/cache.ts'
import {
  ChainRefused,
  describeReport,
  Guard,
  lastEpoch,
  NothingToMeasure,
  offeredChanges,
  openEpoch,
  parseChange,
  whatIf,
} from '../core/src/index.ts'

const netuid = Number(process.argv[2])
const guard = new Guard({ onWait: (s) => console.error(`  waiting ${s} s`) })
const cache = new DiskCache()
const block = Number(process.argv[3]) || (await lastEpoch(guard, netuid)).block
const onStep = (text) => console.error(`  ${new Date().toISOString().slice(11, 19)} ${text}`)
const e = await openEpoch({ netuid, block, guard, cache }, onStep)
await cache.save(e.f.store)
const runs = []
for (const text of await offeredChanges(e)) {
  try {
    const report = await whatIf({ netuid, block, change: parseChange(text), guard, cache, onStep })
    const moved = report.slots.filter((s) => s.moved)
    const gain = moved.filter((s) => s.after > s.before).length
    // slots whose movement is somebody's gain or loss: what is withheld from the owner's own slots is not counted
    runs.push({ text, movedSlots: moved.length, lose: moved.length - gain, gain, report })
    console.log(`\n${describeReport(report)}`)
  } catch (err) {
    if (!(err instanceof ChainRefused || err instanceof NothingToMeasure)) throw err
    runs.push({ text, refused: err.message })
    console.log(`\n${text}: ${err.message}`)
  }
}
const lead = runs.find((r) => !r.text.startsWith('--split') && r.movedSlots >= 3)
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
const out = { netuid, block, runtime: e.f.spec, dryfork: commit, lead: lead?.text ?? null, runs }
writeFileSync(`evidence/what-if-${netuid}.json`, `${JSON.stringify(out, null, 1)}\n`)
console.log(`\nlead: ${out.lead}`)
process.exit(0)
