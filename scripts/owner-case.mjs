// One change an owner really made, three times over: the epoch after it run without the change, run with the change made
// again through dryfork, and what mainnet itself paid. Every slot's pay in each, so that anybody can put the three next
// to each other. Mainnet's column is read from mainnet's own block, not from the fork.
// Reads mainnet only. usage: node scripts/owner-case.mjs M2      writes evidence/owner-case-<subnet>.json
import { readFileSync, writeFileSync } from 'node:fs'
import { DiskCache } from '../core/src/cache.ts'
import {
  alpha,
  Guard,
  openFork,
  paidTo,
  proveChange,
  readPay,
  stored,
  subnetName,
  u16le,
} from '../core/src/index.ts'

const id = process.argv[2] ?? 'M2'
const listed = (file) =>
  JSON.parse(readFileSync(new URL(`../evidence/${file}`, import.meta.url), 'utf8')).rows
// a row's number is its place in the list, as `dryfork prove --row` counts them
const file = { M: 'proof-mechanisms-v1.json', C: 'proof-changes-v1.json' }[id[0]]
const row = file && listed(file)[Number(id.slice(1)) - 1]
if (!row) throw new Error(`no row ${id} in the lists of owner changes`)

const guard = new Guard({ onWait: (s) => console.error(`  waiting ${s} s`) })
const cache = new DiskCache()
const onStep = (text) => console.error(`  ${text}`)
const p = await proveChange(row, { guard, cache, onStep })
const { without, withIt } = p.sides

// mainnet's own block: the state after it, read from the node
const main = await openFork({ block: p.block, guard, sibling: without.f })
const sub = u16le(p.netuid)
const { store } = main
const people = []
for (let uid = 0; uid < without.pay.slots.length; uid++) people.push(main.entry('Keys').key(sub, u16le(uid)))
await store.loadKeys([
  ...people,
  ...['SubnetworkN', 'SubnetOwner', 'SubnetOwnerHotkey'].map((name) => main.entry(name).key(sub)),
  main.entry('System.Events').key(),
])
const hotkeys = await Promise.all(people.map((key) => stored(main.layer, key)))
await store.loadKeys(
  hotkeys.filter(Boolean).map((h) => main.entry('Owner').key(Buffer.from(h.slice(2), 'hex'))),
)
for (const name of ['AlphaDividendsPerSubnet', 'RootAlphaDividendsPerSubnet'])
  await store.loadPrefix(main.entry(name).under(sub))
// the takes in force are read before the block, as the chain does
const mainnet = await readPay(main, p.netuid, without.f.layer, main.layer)

const slots = mainnet.slots.flatMap((s, i) => {
  const [a, b, c] = [without.pay.slots[i], withIt.pay.slots[i], s]
  const pay = { without: alpha(paidTo(a)), with: alpha(paidTo(b)), mainnet: alpha(paidTo(c)) }
  return pay.without || pay.with || pay.mainnet ? [{ uid: s.uid, hotkey: s.hotkey, ...pay }] : []
})
const { sides: _, slots: moved, ...proof } = p
const out = {
  row: id,
  netuid: p.netuid,
  subnetName: await subnetName(without.f, p.netuid),
  proof,
  slotsMoved: moved.map((s) => s.uid),
  sameAsMainnet: slots.filter((s) => s.with === s.mainnet).length,
  paidSlots: slots.length,
  slots: slots.sort((x, y) => y.mainnet - x.mainnet || x.uid - y.uid),
  withheld: {
    without: alpha(without.pay.withheld),
    with: alpha(withIt.pay.withheld),
    mainnet: alpha(mainnet.withheld),
  },
  measuredAt: new Date().toISOString(),
}
const to = `evidence/owner-case-${p.netuid}.json`
writeFileSync(new URL(`../${to}`, import.meta.url), `${JSON.stringify(out, null, 1)}\n`)
console.error(`${to}: ${out.sameAsMainnet} of ${out.paidSlots} paid slots equal to mainnet to the last digit`)
await guard.close()
