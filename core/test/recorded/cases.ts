import { readFileSync } from 'node:fs'
import { applyChange, Branches } from '../../src/apply.ts'
import { parseChange } from '../../src/change.ts'
import type { Fork } from '../../src/engine.ts'
import { buildBlock, stored } from '../../src/engine.ts'
import type { Guard } from '../../src/guard.ts'
import { u16le } from '../../src/keys.ts'
import type { Layer } from '../../src/layer.ts'
import { openEpoch } from '../../src/prove.ts'
import { proveChange } from '../../src/real-change.ts'
import { whatIfTempo } from '../../src/tempo.ts'

const { rows } = JSON.parse(
  readFileSync(new URL('../../../evidence/proof-changes-v1.json', import.meta.url), 'utf8'),
)

/** Row C1: the owner of subnet 3 changed the consensus mode. Once as it is, once with the change step doing nothing. */
export async function realChange(guard: Guard) {
  let seen: { f: Fork; start: Layer; changed: Layer } | undefined
  const made = await proveChange(rows[0], {
    guard,
    change: async (b, netuid, change) => {
      await applyChange(b, netuid, change)
      seen = { f: b.f, start: b.control, changed: b.changed }
    },
  })
  const typed = new Branches(seen!.f, seen!.start)
  await applyChange(typed, rows[0].netuid, parseChange('--set epoch_consensus=null'))
  const left = await proveChange(rows[0], { guard, change: async () => {} })
  return { made, left, typed: typed.changed.changes, runner: seen!.changed.changes }
}

const NETUID = 28
const EPOCH = 9_772_279
/** Subnet 28 hides its weights, and in this block twelve validators' weights were opened just before the epoch ran. */
export async function opening(guard: Guard) {
  const e = await openEpoch({ netuid: NETUID, block: EPOCH, guard })
  const { f, real } = e
  const parent = { number: f.block, hash: f.hash }
  const build = (layer: Layer) => buildBlock(f, { ...parent, layer }, { like: real })
  const row = (uid: number) => f.entry('Weights').key(u16le(NETUID), u16le(uid))
  const unchanged = await build(f.layer)
  const slots = Array.from({ length: 256 }, (_, uid) => uid)
  // a validator whose own row was written in this block, out of its hidden weights
  const opened = slots.filter((uid) => unchanged.diff.has(row(uid)))
  const validator = opened[0]!
  const b = new Branches(f)
  await applyChange(
    b,
    NETUID,
    parseChange(`--weights ${JSON.stringify([{ validator, mechanism: 0, weights: { 5: 1 } }])}`),
  )
  const written = await stored(b.changed, row(validator))
  const after = await build(b.changed)
  // the same row with the hidden weights left where they are
  const careless = await build(f.layer.fork([[row(validator), written]]))
  return {
    opened: opened.length,
    written,
    unchanged: await stored(unchanged.layer, row(validator)),
    changed: await stored(after.layer, row(validator)),
    careless: await stored(careless.layer, row(validator)),
    hidden: b.edits.filter((x) => x.label.startsWith('hidden weights')).length,
  }
}

export const AFTER = 9_780_113
export const SPLIT = '--split owner=18,validator=41,miner=rest'
/** Two new blocks of subnet 114 after its last real epoch, with a split and with a validator that goes quiet. */
export async function twoBlocks(guard: Guard) {
  const run = (text: string) =>
    whatIfTempo({ netuid: 114, block: AFTER, blocks: 2, change: parseChange(text), guard, send: false })
  return { split: await run(SPLIT), silence: await run('--silence 0') }
}
