import type { Report } from '../core/src/index.ts'

/**
 * How far the pay in a report is from the pots it came from, in alpha: miners, then validators with root. The pots are
 * those one block before the epoch; the epoch's own block adds one more part of the same size.
 */
export const payOff = (r: Report): number[] =>
  (['before', 'after'] as const).flatMap((side) => {
    const pot = r.pot[side === 'before' ? 'control' : 'changed']
    const full = (alpha: number) => (alpha * r.pot.blocks) / (r.pot.blocks - 1)
    const { miners, withheld, validators } = r.totals
    return [
      miners[side] + withheld[side] - full(pot.miner),
      validators[side] - full(pot.validator + pot.root),
    ]
  })
