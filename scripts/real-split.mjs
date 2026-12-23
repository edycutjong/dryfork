// Subnet 114's owner changed the split in block 9,779,022 (miners 52% -> 71.5%, validators 30% -> 10.5%). Two questions
// about the first epoch whose pots were filled wholly under the new split, block 9,779,393:
//   1. who gained and who lost by it: the epoch as it was, against the same epoch with its pots divided by the old split;
//   2. is our rule right about pay: the last full pots of the old split, divided by the new one, put in place of mainnet's.
// Reads mainnet only. usage: node scripts/real-split.mjs
import { writeFileSync } from 'node:fs'
import { DiskCache } from '../core/src/cache.ts'
import {
  alpha,
  Branches,
  checkControl,
  divideAgain,
  Guard,
  openEpoch,
  openFork,
  paidTo,
  parseChange,
  percentOf,
  potEdits,
  readPots,
  readSplit,
  runEpoch,
  SPLIT_PARTS,
  stored,
  toNumber,
  u16le,
  whatIf,
} from '../core/src/index.ts'

const [netuid, call, block] = [114, 9_779_022, 9_779_393]
const guard = new Guard({ onWait: (s) => console.error(`  waiting ${s} s`) })
const cache = new DiskCache()
const onStep = (text) => console.error(`  ${text}`)

const e = await openEpoch({ netuid, block, guard, cache }, onStep)
await cache.save(e.f.store)
const { split: next } = await readSplit(e.f, e.f.layer, netuid)

// the owner's last epoch before the call, one block before it ran: a full pot under the old split
const before = await openFork({ block: call - 1, guard, sibling: e.f })
const last = toNumber(await stored(before.layer, before.entry('LastEpochBlock').key(u16le(netuid))))
const old = await openFork({ block: last - 1, guard, sibling: e.f })
const { split: was } = await readSplit(old, old.layer, netuid)
const ours = divideAgain(await readPots(old, old.layer, netuid), was, next).pots

const b = new Branches(e.f)
const real = await readPots(e.f, b.control, netuid)
for (const { pot, key, value } of potEdits(e.f, netuid, real, ours))
  await b.applyToChanged(`${pot} pot`, key, value)
const [a, c] = [await runEpoch(e, e.f, b.control), await runEpoch(e, e.f, b.changed)]
const control = await checkControl(e, b.control, a.built, onStep)
const pay = a.pay.slots.flatMap((s, i) => {
  const [mainnet, withOurs] = [alpha(paidTo(s)), alpha(paidTo(c.pay.slots[i]))]
  return mainnet || withOurs
    ? [
        {
          uid: s.uid,
          mainnet,
          ours: withOurs,
          percent: (100 * Math.abs(withOurs - mainnet)) / Math.max(mainnet, withOurs),
        },
      ]
    : []
})
const large = pay.filter((s) => s.mainnet >= 0.001)

const typed = `--split ${SPLIT_PARTS.filter((p) => p !== 'miner' && was[p])
  .map((p) => `${p}=${percentOf(was[p])}`)
  .join(',')},miner=rest`
const back = await whatIf({ netuid, block, change: parseChange(typed), guard, cache, send: false, onStep })
const slots = back.slots
  .filter((s) => s.moved)
  // the report's "after" is the old split; the owner's change goes the other way
  .map((s) => ({ uid: s.uid, hotkey: s.hotkey, role: s.role, withoutTheChange: s.after, asItWas: s.before }))
  .sort((x, y) => y.asItWas - y.withoutTheChange - (x.asItWas - x.withoutTheChange))
// the report's "after" is the old split, so its two names would read the wrong way round here
const named = ({ neverPaidPercent: _, ...totals }) =>
  Object.fromEntries(
    Object.entries(totals).map(([k, v]) => [k, { withoutTheChange: v.after, asItWas: v.before }]),
  )
const shares = (s) => Object.fromEntries(SPLIT_PARTS.map((p) => [p, percentOf(s[p])]))
const out = {
  netuid,
  call,
  block,
  old: shares(was),
  new: shares(next),
  control: {
    entries: control.entries,
    equal: control.equal,
    moved: control.moved,
    movedEqual: control.movedEqual,
  },
  whoGainedAndLost: {
    gained: slots.filter((s) => s.asItWas > s.withoutTheChange).length,
    lost: slots.filter((s) => s.asItWas < s.withoutTheChange).length,
    totals: named(back.totals),
    slots,
  },
  payWithOurPots: {
    oldPotsAt: last - 1,
    pots: Object.fromEntries(
      Object.keys(real).map((p) => [p, { mainnet: alpha(real[p]), ours: alpha(ours[p]) }]),
    ),
    slots: pay,
    slotsPaid: large.length,
    worstPercent: Math.max(...large.map((s) => s.percent)),
    worstAlpha: Math.max(...pay.map((s) => Math.abs(s.ours - s.mainnet))),
  },
}
writeFileSync('evidence/real-split-114.json', `${JSON.stringify(out, null, 1)}\n`)
console.log(
  JSON.stringify(
    {
      ...out,
      whoGainedAndLost: { ...out.whoGainedAndLost, slots: slots.slice(0, 3).concat(slots.slice(-3)) },
      payWithOurPots: { ...out.payWithOurPots, slots: undefined },
    },
    null,
    1,
  ),
)
process.exit(0)
