// The split of one subnet in both modes: the real pots divided again by our rule, and pots the chain fills by itself.
// usage: node scripts/split-modes.mjs [netuid] [block of a past epoch] [split] [blocks]      (reads the archive node)
import { writeFileSync } from 'node:fs'
import { DiskCache } from '../core/src/cache.ts'
import { describeReport, Guard, parseChange, whatIf, whatIfTempo } from '../core/src/index.ts'

const [netuid = '114', block = '9780113', split = 'owner=18,validator=41,miner=rest', blocks = '36'] =
  process.argv.slice(2)
const onStep = (text) => console.error(`  ${text}`)
const guard = new Guard({ onWait: (s, why) => onStep(`waiting ${s} s: ${why}`) })
const shared = {
  netuid: Number(netuid),
  block: Number(block),
  change: parseChange(`--split ${split}`),
  guard,
  cache: new DiskCache(),
  send: false,
  onStep,
}
const rewind = await whatIf(shared)
const tempo = await whatIfTempo({ ...shared, blocks: Number(blocks) })
console.error(describeReport(tempo))

const pct = ({ before, after }) => (before ? 100 * (after / before - 1) : null)
// how far the two answers are from each other, in percent of the new pay: x184 against x183 is little
const apartIn = (r, t) => (t > -100 ? 100 * Math.abs((100 + r) / (100 + t) - 1) : r === t ? 0 : 100)
const pots = ['miners', 'validators', 'owner']
const inTempo = new Map(tempo.slots.map((s) => [s.uid, s]))
const both = rewind.slots.flatMap((s) => {
  const t = inTempo.get(s.uid)
  return s.pct === null || !t || t.pct === null || (!s.moved && !t.moved)
    ? []
    : [{ uid: s.uid, role: s.role, rewind: s.pct, tempo: t.pct, apart: apartIn(s.pct, t.pct) }]
})
const apart = both.map((s) => s.apart).sort((a, b) => a - b)
const out = {
  about:
    'How much the same split moves each pot and each slot, in percent, in both modes. rewind: a real epoch again, its pots divided by our rule. tempo: new blocks after that epoch, filled by the chain. apart: how far the new pay of a slot is from the other mode, in percent of it.',
  netuid: shared.netuid,
  startedAfter: tempo.tempo.startedAfter,
  split: rewind.pot.split,
  blocks: tempo.pot.blocks,
  of: tempo.pot.of,
  goneQuiet: tempo.tempo.silent,
  pots: Object.fromEntries(
    pots.map((p) => [p, { rewind: pct(rewind.totals[p]), tempo: pct(tempo.totals[p]) }]),
  ),
  slots: {
    compared: both.length,
    sameDirection: both.filter((s) => Math.sign(s.rewind) === Math.sign(s.tempo)).length,
    largestDistance: apart.at(-1) ?? null,
    middleDistance: apart[apart.length >> 1] ?? null,
    each: both,
  },
  seconds: { rewind: rewind.timing.seconds, tempo: tempo.timing.seconds },
}
writeFileSync(`evidence/split-modes-${netuid}.json`, `${JSON.stringify(out, null, 1)}\n`)
writeFileSync(`evidence/tempo-${netuid}.json`, `${JSON.stringify(tempo, null, 1)}\n`)
console.log(JSON.stringify({ ...out, slots: { ...out.slots, each: undefined } }, null, 1))
process.exit(0)
