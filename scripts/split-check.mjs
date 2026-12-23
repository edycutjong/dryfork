// Every recorded split change: divide the last pots filled wholly under the old split again by the new one, with the
// product's own function, and compare with the pots at the end of the first tempo filled wholly under the new split.
// Reads mainnet only. usage: node scripts/split-check.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { u8aToHex } from '@polkadot/util'
import {
  divideAgain,
  Guard,
  mapPrefix,
  POT_ENTRIES,
  percentOf,
  readAt,
  SPLIT_PARTS,
  toBig,
  toNumber,
  u16le,
  u64List,
} from '../core/src/index.ts'

const { rows } = JSON.parse(readFileSync('evidence/split-changes-v1.json', 'utf8'))
const guard = new Guard({ onWait: (s) => console.error(`  waiting ${s} s`) })
// what the runtime reads where a subnet has no split of its own (from the metadata of v601)
const DEFAULT_SPLIT = '0x1400000000000000000000000000000000142e142e142e142ef5e8f5e8f5e8f568f6e8f5e8f5e8f568'
const key = (name, netuid) => u8aToHex(mapPrefix('SubtensorModule', name)) + u8aToHex(u16le(netuid)).slice(2)
const alpha = (rao) => Number(rao) / 1e9

const at = async (netuid, block) => {
  const hash = await guard.send('chain_getBlockHash', [block])
  const names = [
    ...Object.values(POT_ENTRIES),
    'LastEpochBlock',
    'Tempo',
    'SubnetEmissionWeights',
    'NetworksAdded',
  ]
  const keys = names.map((n) => key(n, netuid))
  const got = await readAt(guard, hash, keys)
  const value = (name) => got.get(keys[names.indexOf(name)])
  const raw = value('SubnetEmissionWeights')
  const split = Object.fromEntries(SPLIT_PARTS.map((p, i) => [p, u64List(raw ?? DEFAULT_SPLIT)[i]]))
  return {
    pots: Object.fromEntries(Object.entries(POT_ENTRIES).map(([pot, n]) => [pot, toBig(value(n))])),
    split,
    last: toNumber(value('LastEpochBlock')),
    tempo: toNumber(value('Tempo')),
  }
}
const same = (a, b) => SPLIT_PARTS.every((p) => a.split[p] === b.split[p])
const shown = (s) => Object.fromEntries(SPLIT_PARTS.map((p) => [p, percentOf(s.split[p])]))

const out = []
for (const { netuid, call } of rows) {
  const before = await at(netuid, call - 1)
  const { last, tempo } = before
  const end = last + 2 * tempo - 1
  const [a, aStart, z, zStart] = await Promise.all(
    [last - 1, last - tempo + 1, end, last + tempo + 1].map((b) => at(netuid, b)),
  )
  const row = { netuid, call, oldPotsAt: last - 1, newPotsAt: end, old: shown(a), new: shown(z) }
  const skip = (why) => out.push({ ...row, notScored: why })
  if (!last || a.last !== last - tempo || z.last !== last + tempo) skip('the epochs are not one tempo apart')
  else if (!same(a, aStart) || !same(z, zStart)) skip('a pot was filled under two splits')
  else {
    let ours
    try {
      ours = divideAgain(a.pots, a.split, z.split).pots
    } catch (e) {
      skip(e.message)
      continue
    }
    // the line between validators and root moves by itself from tempo to tempo, so they are scored together
    const three = (p) => ({ miners: p.miner, owner: p.owner, validatorsWithRoot: p.validator + p.root })
    const [x, y] = [three(ours), three(z.pots)]
    const off = Object.fromEntries(
      Object.keys(x).map((k) => {
        const alphaOff = alpha(x[k] - y[k])
        return [
          k,
          {
            ours: alpha(x[k]),
            mainnet: alpha(y[k]),
            alpha: alphaOff,
            percent: alphaOff ? (100 * Math.abs(alphaOff)) / Math.max(alpha(x[k]), alpha(y[k])) : 0,
          },
        ]
      }),
    )
    const worst = Object.values(off).reduce(
      (m, o) => ({ alpha: Math.max(m.alpha, Math.abs(o.alpha)), percent: Math.max(m.percent, o.percent) }),
      { alpha: 0, percent: 0 },
    )
    out.push({
      ...row,
      ...off,
      validatorsAlone: { ours: alpha(ours.validator), mainnet: alpha(z.pots.validator) },
      worst,
    })
  }
  console.error(
    `subnet ${netuid} ${call}: ${out.at(-1).notScored ?? `${out.at(-1).worst.percent.toFixed(4)}%`}`,
  )
}
const scored = out.filter((r) => r.worst)
const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1]
const worst = (k) => scored.map((r) => r.worst[k])
const summary = {
  changes: out.length,
  scored: scored.length,
  notScored: out.length - scored.length,
  withinOnePercent: scored.filter((r) => r.worst.percent <= 1).length,
  worst: { alpha: Math.max(...worst('alpha')), percent: Math.max(...worst('percent')) },
  median: { alpha: middle(worst('alpha')), percent: middle(worst('percent')) },
}
writeFileSync('evidence/split-check.json', `${JSON.stringify({ summary, rows: out }, null, 1)}\n`)
console.log(JSON.stringify(summary, null, 1))
process.exit(0)
