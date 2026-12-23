import { readFileSync } from 'node:fs'
import { u8aConcat, u8aToHex } from '@polkadot/util'
import { describe, expect, it } from 'vitest'
import type { Fork } from '../src/engine.ts'
import { Guard } from '../src/guard.ts'
import { compactOf, u16le } from '../src/keys.ts'
import { Layer } from '../src/layer.ts'
import { describeReport } from '../src/report.ts'
import type { Report } from '../src/report-types.ts'
import type { Hex } from '../src/store.ts'
import { Store } from '../src/store.ts'
import { fellSilent } from '../src/tempo.ts'
import { FakeNode } from './fake.ts'

const key = (name: string, sub: Uint8Array): Hex => u8aToHex(u8aConcat(new TextEncoder().encode(name), sub))
const f = { entry: (name: string) => ({ key: (sub: Uint8Array) => key(name, sub) }) } as unknown as Fork
const bools = (...v: number[]) => u8aToHex(u8aConcat(compactOf(v.length), new Uint8Array(v)))
const numbers = (...v: number[]) => u8aToHex(u8aConcat(compactOf(v.length), ...v.map((x) => u16le(x))))

describe('validators that go quiet only because a fork has no new weights', () => {
  const sub = u16le(7)
  const store = new Store(new Guard({ upstream: new FakeNode() }), '0x01')
  const was = new Layer(store).fork([
    [key('Active', sub), bools(1, 1, 1, 0)],
    [key('ValidatorPermit', sub), bools(1, 1, 0, 1)],
    [key('StakeWeight', sub), numbers(300, 100, 900, 50)],
  ])

  it('are counted with their part of the stake that counted before', async () => {
    // slot 2 has no permit and slot 3 was quiet already: neither is news
    const is = was.fork([[key('Active', sub), bools(1, 0, 0, 0)]])
    expect(await fellSilent(f, 7, was, is)).toEqual({ validators: 1, stakePercent: 25 })
  })
  it('are none when everybody still counts', async () => {
    expect(await fellSilent(f, 7, was, was)).toEqual({ validators: 0, stakePercent: 0 })
  })
})

describe('a report of blocks mainnet never had', () => {
  const file = new URL('../../evidence/tempo-114.json', import.meta.url)
  const real: Report = JSON.parse(readFileSync(file, 'utf8'))
  const text = describeReport(real)

  it('shows shares and no amounts while the pot is not full', () => {
    expect(real.pot.blocks).toBeLessThan(real.pot.of)
    expect(text).toContain(`${real.pot.blocks} of ${real.pot.of} blocks. Compare shares, not amounts`)
    const slots = text.split('\n').filter((l) => /^ {2}slot /.test(l))
    expect(slots.length).toBeGreaterThan(0)
    for (const l of slots) expect(l).toMatch(/% -> +\d+\.\d+% of the pay/)
    expect(text.split('\n').filter((l) => / -> .*\balpha\b/.test(l))).toEqual([])
  })
  it('never calls its unchanged side checked, and shows the last real epoch beside it', () => {
    expect(text).toContain('no mainnet check in this mode')
    expect(text).toContain(`block ${real.tempo!.startedAfter}, run again: equal to mainnet: `)
    expect(text).not.toContain('which already happened')
  })
  it('shows amounts when the chain filled the whole pot', () => {
    const full = describeReport({ ...real, pot: { ...real.pot, blocks: real.pot.of } })
    expect(full).not.toContain('Compare shares')
    expect(full).toMatch(/slot .* alpha /)
  })
})
