import type { SplitPart } from './change.ts'
import { SPLIT_PARTS } from './change.ts'
import type { Fork } from './engine.ts'
import { effective, stored } from './engine.ts'
import { NothingToMeasure, Usage } from './errors.ts'
import { toBig, u16le, u64List, u64le } from './keys.ts'
import type { Layer } from './layer.ts'

/** the chain writes a share as parts of this */
export const ONE = 2n ** 64n - 1n

/** Alpha that waits for the epoch, in rao. */
export interface Pots {
  miner: bigint
  validator: bigint
  root: bigint
  owner: bigint
  gamma: bigint
}
export const POT_ENTRIES: Record<keyof Pots, string> = {
  miner: 'PendingServerEmission',
  validator: 'PendingValidatorEmission',
  root: 'PendingRootAlphaDivs',
  owner: 'PendingOwnerCut',
  gamma: 'PendingGammaEmission',
}
export type Split = Record<SplitPart, bigint>

export async function readPots(f: Fork, layer: Layer, netuid: number): Promise<Pots> {
  const pots = {} as Pots
  for (const [pot, name] of Object.entries(POT_ENTRIES))
    pots[pot as keyof Pots] = f.has(name) ? toBig(await stored(layer, f.entry(name).key(u16le(netuid)))) : 0n
  return pots
}

export async function readSplit(
  f: Fork,
  layer: Layer,
  netuid: number,
): Promise<{ split: Split; gamma: bigint }> {
  const values = u64List(await effective(f, layer, 'SubnetEmissionWeights', u16le(netuid)))
  if (values.length !== SPLIT_PARTS.length)
    throw new NothingToMeasure(`subnet ${netuid} has a split of ${values.length} parts, not 5`)
  const split = Object.fromEntries(SPLIT_PARTS.map((p, i) => [p, values[i]])) as Split
  // what is missing to one goes to other subnets
  return { split, gamma: ONE - values.reduce((a, b) => a + b, 0n) }
}

/** percent with up to six decimals, as parts of ONE, rounded down */
const partsOf = (percent: number): bigint => (BigInt(Math.round(percent * 1e6)) * ONE) / 100_000_000n
export const percentOf = (parts: bigint): number => Number((parts * 10_000_000n) / ONE) / 100_000

/** The full new split: parts nobody named keep their stored value, "rest" takes what is left. */
export function newSplit(
  now: Split,
  gamma: bigint,
  asked: Partial<Record<SplitPart, number | 'rest'>>,
): Split {
  const out = { ...now }
  let rest: SplitPart | undefined
  for (const part of SPLIT_PARTS) {
    const share = asked[part]
    if (share === 'rest') rest = part
    else if (share !== undefined) out[part] = partsOf(share)
  }
  if (!rest) throw new Usage('exactly one part of --split must be "rest"')
  out[rest] = 0n
  out[rest] = ONE - gamma - SPLIT_PARTS.reduce((sum, p) => sum + out[p], 0n)
  if (out[rest] < 0n) throw new Usage(`the shares add up to more than 100%: nothing is left for ${rest}`)
  return out
}

/** the smallest share a whole can be read from: a thousandth, where rounding costs at most 0.000002 alpha */
const READABLE = ONE / 1000n

export interface Divided {
  /** the whole output behind these pots, in rao */
  total: bigint
  pots: Pots
}

/**
 * Divide a full pot again by a new split. Root's pot stays: the chain takes root's part off the top of the
 * validators' share by a rule that does not look at the split.
 */
export function divideAgain(pots: Pots, old: Split, next: Split): Divided {
  // Miners' and owner's pots are never touched by root, so they say best what the whole was. But a share can be mere
  // dust: subnet 60 kept 1 part in 2^64 for its miners, and nothing can be worked out from an empty pot.
  const untouched = old.miner + old.owner
  let total = 0n
  if (untouched >= READABLE) total = ((pots.miner + pots.owner) * ONE) / untouched
  else if (old.validator >= READABLE) total = ((pots.validator + pots.root) * ONE) / old.validator
  if (total === 0n)
    throw new NothingToMeasure('the split in force fills no pot, so there is nothing to divide again')
  if (pots.validator === 0n && old.validator > 0n && pots.root > 0n && next.validator !== old.validator)
    throw new NothingToMeasure(
      "root took the validators' whole share in this epoch, so its full part cannot be read from the pots",
    )
  const validator = pots.validator + (total * next.validator) / ONE - (total * old.validator) / ONE
  if (validator < 0n)
    throw new NothingToMeasure("the validators' new share would not cover the part root took in this epoch")
  return {
    total,
    pots: {
      miner: (total * next.miner) / ONE,
      owner: (total * next.owner) / ONE,
      validator,
      root: pots.root,
      gamma: pots.gamma,
    },
  }
}

export const potEdits = (f: Fork, netuid: number, before: Pots, after: Pots) =>
  (Object.keys(POT_ENTRIES) as (keyof Pots)[])
    .filter((p) => before[p] !== after[p])
    .map((p) => ({ pot: p, key: f.entry(POT_ENTRIES[p]).key(u16le(netuid)), value: hex(u64le(after[p])) }))
const hex = (u: Uint8Array) => `0x${[...u].map((b) => b.toString(16).padStart(2, '0')).join('')}`

/** Allowed distance between our proportions and the chain's own next block, in rao: rounding of five shares. */
export const FILL_TOLERANCE = 5n

/**
 * Does the chain divide its next block the way we divided the pots? `was` and `is` are what one block adds to empty
 * pots under the old and the new split. Returns the largest distance in rao.
 */
export function fillDistance(was: Pots, is: Pots, old: Split, next: Split): bigint {
  const expected = divideAgain(was, old, next).pots
  const off = (['miner', 'owner', 'validator', 'root'] as const).map((p) => {
    const d = is[p] - expected[p]
    return d < 0n ? -d : d
  })
  // biome-ignore lint/complexity/useMathMinMax: Math.max does not take a bigint
  return off.reduce((a, b) => (a > b ? a : b), 0n)
}
