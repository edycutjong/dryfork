import { describe, expect, it } from 'vitest'
import { NothingToMeasure, Usage } from '../src/errors.ts'
import { takeOf } from '../src/pay.ts'
import type { Pots, Split } from '../src/pots.ts'
import { divideAgain, fillDistance, newSplit, ONE, percentOf } from '../src/pots.ts'
import { epochBefore, firstOpen, frozen } from '../src/send.ts'

const share = (p: number) => (BigInt(p * 1000) * ONE) / 100_000n
const split = (owner: number, validator: number): Split => {
  const [o, v] = [share(owner), share(validator)]
  return { burn: 0n, recycle: 0n, owner: o, validator: v, miner: ONE - o - v }
}
/** SN114 before its epoch in block 9,780,113, in rao */
const real: Pots = {
  miner: 256_685_000_000n,
  validator: 595_000_000n,
  root: 37_100_000_000n,
  owner: 64_620_000_000n,
  gamma: 0n,
}

describe('a new split', () => {
  it('keeps parts nobody named to the last unit and gives the rest to one', () => {
    const now = split(18, 10.5)
    const next = newSplit(now, 0n, { validator: 41, miner: 'rest' })
    expect(next.owner).toBe(now.owner)
    expect(Object.values(next).reduce((a, b) => a + b)).toBe(ONE)
    expect(percentOf(next.miner)).toBeCloseTo(41, 4)
  })

  it("leaves other subnets' share out of the rest", () => {
    const gamma = share(0.8)
    const next = newSplit({ ...split(15, 40), miner: share(44.2) }, gamma, { miner: 'rest' })
    expect(Object.values(next).reduce((a, b) => a + b)).toBe(ONE - gamma)
  })

  it('refuses shares that add up to more than everything', () => {
    expect(() => newSplit(split(18, 41), 0n, { validator: 90, miner: 'rest' })).toThrow(Usage)
  })
})

describe('dividing a full pot again', () => {
  it('gives back the same pots under the same split, within rounding', () => {
    const old = split(18, 41)
    const total = 1_000_000_000n
    const pots = {
      miner: (total * old.miner) / ONE,
      owner: (total * old.owner) / ONE,
      root: 100n,
      validator: (total * old.validator) / ONE - 100n,
      gamma: 0n,
    }
    const { pots: again } = divideAgain(pots, old, old)
    for (const p of ['miner', 'owner', 'validator', 'root'] as const)
      expect(Number(again[p] - pots[p])).toBeCloseTo(0, -1)
  })

  it("keeps root's pot and moves the validators' by the difference of the shares", () => {
    const { total, pots } = divideAgain(real, split(18, 10.5), split(18, 41))
    expect(pots.root).toBe(real.root)
    const gained = Number(pots.validator - real.validator)
    expect(gained / Number(total)).toBeCloseTo(0.305, 6)
    expect(Number(pots.miner) / Number(total)).toBeCloseTo(0.41, 6)
  })

  it("refuses a split that would not cover root's part", () => {
    expect(() => divideAgain(real, split(18, 10.5), split(18, 5))).toThrow(/cover the part root took/)
  })

  it("refuses when root took the validators' whole share", () => {
    expect(() => divideAgain({ ...real, validator: 0n }, split(18, 10), split(18, 41))).toThrow(
      NothingToMeasure,
    )
  })

  it('refuses a split that filled no pot', () => {
    const burned = { burn: ONE, recycle: 0n, owner: 0n, validator: 0n, miner: 0n }
    expect(() => divideAgain(real, burned, split(18, 41))).toThrow(/fills no pot/)
  })

  it('refuses pots that are empty, though the split would fill them', () => {
    const empty: Pots = { miner: 0n, validator: 0n, root: 0n, owner: 0n, gamma: 0n }
    expect(() => divideAgain(empty, split(30, 50), split(30, 41))).toThrow(/fills no pot/)
  })

  // subnet 60, block 9,752,676: the owner's share went from 0 to 18%, and mainnet then filled 64.62 alpha
  it('does not read the whole from a share that is only dust', () => {
    const old = { burn: ONE - share(5.8) - 1n, recycle: 0n, owner: 0n, validator: share(5.8), miner: 1n }
    const next = { ...old, burn: old.burn - share(18), owner: share(18) }
    const pots: Pots = { miner: 0n, validator: 342_485_644n, root: 20_479_514_356n, owner: 0n, gamma: 0n }
    const { pots: again } = divideAgain(pots, old, next)
    expect(Number(again.owner) / 1e9).toBeCloseTo(64.62, 5)
    expect(again.validator).toBe(pots.validator)
  })

  it('notices a chain that divides its next block another way', () => {
    const [old, next] = [split(18, 10.5), split(18, 41)]
    const was: Pots = {
      miner: 715_000_000n,
      owner: 180_000_000n,
      validator: 2_000_000n,
      root: 103_000_000n,
      gamma: 0n,
    }
    const is = divideAgain(was, old, next).pots
    expect(fillDistance(was, is, old, next)).toBe(0n)
    expect(fillDistance(was, { ...is, miner: is.miner + 900n }, old, next)).toBe(900n)
  })
})

describe("the validator's take", () => {
  it.each([1n, 17n, 65_535n, 27_900_000_123n])('is rebuilt from what is left of %i', (total) => {
    for (const rate of [0n, 1n, 11_796n, 65_534n]) {
      const net = total - (total * rate) / 65_535n
      const rebuilt = net + takeOf(net, rate)
      // several totals can leave the same rest; the smallest of them is meant
      expect(rebuilt - (rebuilt * rate) / 65_535n).toBe(net)
      expect(rebuilt).toBeLessThanOrEqual(total)
    }
  })
})

describe('when an owner may send', () => {
  const s = { tempo: 360, lastEpoch: 1000, freeze: 10 }
  it('follows the schedule of the epochs', () => {
    expect([999, 1000, 1359, 1360, 1720].map((b) => epochBefore(s, b))).toEqual([
      1000, 1000, 1000, 1360, 1720,
    ])
  })
  it('waits until the freeze window is over', () => {
    expect(frozen(s, 1350)).toBe(false)
    expect(frozen(s, 1351)).toBe(true)
    expect(firstOpen(s, 1355)).toBe(1360)
    expect(firstOpen({ ...s, freeze: 400 }, 1355)).toBeNull()
  })
})
