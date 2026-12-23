import { describe, expect, it } from 'vitest'
import type { Built, Fork } from '../src/engine.ts'
import { Integrity } from '../src/errors.ts'
import { Guard } from '../src/guard.ts'
import type { Part } from '../src/keys.ts'
import { makeEntry, u16le } from '../src/keys.ts'
import { Layer } from '../src/layer.ts'
import { compareEpoch, RESULT_SET } from '../src/results.ts'
import { Store } from '../src/store.ts'
import { FakeNode } from './fake.ts'

const NETUID = 7
const net = u16le(NETUID)
const ALICE = new Uint8Array(32).fill(1)
const entries = new Map(
  (
    [
      ...[...RESULT_SET.slots, ...RESULT_SET.clocks].map((n) => [n, ['net'], ['Identity']]),
      ...RESULT_SET.matrices.map((n) => [n, ['mech', 'u16'], ['Identity', 'Identity']]),
      ...RESULT_SET.payouts.map((n) => [n, ['net', 'acct'], ['Identity', 'Blake2_128Concat']]),
      ['TotalHotkeyAlpha', ['acct', 'net'], ['Blake2_128Concat', 'Identity']],
      ['Keys', ['net', 'u16'], ['Identity', 'Identity']],
      ['SubnetworkN', ['net'], ['Identity']],
      ['SubnetOwnerHotkey', ['net'], ['Identity']],
      ['MechanismCountCurrent', ['net'], ['Identity']],
    ] as [string, Part[], string[]][]
  ).map(([name, parts, hashers]) => [
    `SubtensorModule.${name}`,
    makeEntry('SubtensorModule', name, parts, hashers),
  ]),
)
entries.set('System.Events', makeEntry('System', 'Events', [], []))
const full = (name: string) => (name.includes('.') ? name : `SubtensorModule.${name}`)
const key = (name: string, ...parts: Uint8Array[]) => entries.get(full(name))!.key(...parts)

type State = Record<string, string>
const BEFORE: State = {
  [key('SubnetworkN', net)]: '0x0100',
  [key('Keys', net, u16le(0))]: `0x${'01'.repeat(32)}`,
  [key('Incentive', net)]: '0x01',
  [key('BlocksSinceLastStep', net)]: '0x6701000000000000',
  [key('Weights', net, u16le(0))]: '0x0a',
}
const EPOCH: State = {
  ...BEFORE,
  [key('Incentive', net)]: '0x02',
  [key('BlocksSinceLastStep', net)]: '0x0000000000000000',
  [key('AlphaDividendsPerSubnet', net, ALICE)]: '0x03',
  [key('TotalHotkeyAlpha', ALICE, net)]: '0x04',
}

/** the fork wrote `ours`, mainnet has `theirs` */
function compare(ours: State, theirs: State, without: string[] = [], spec = 601) {
  const known = new Map([...entries].filter(([n]) => !without.includes(n)))
  const before = new Store(new Guard({ upstream: new FakeNode(BEFORE) }), '0xbefore')
  const f = {
    guard: new Guard({ upstream: new FakeNode(theirs) }),
    store: before,
    entries: known,
    byPrefix: new Map([...known.values()].map((e) => [e.prefix, e])),
    has: (n: string) => known.has(full(n)),
    entry: (n: string) => known.get(full(n))!,
    registry: { createType: () => [] },
    spec,
  } as unknown as Fork
  const names = new Set([...Object.keys(BEFORE), ...Object.keys(ours)])
  const diff = new Map([...names].filter((k) => ours[k] !== BEFORE[k]).map((k) => [k, ours[k] ?? null]))
  const built: Built = { number: 100, diff, layer: new Layer(before).fork(diff), outcomes: [] }
  return compareEpoch(f, NETUID, built, '0xafter')
}

describe('comparing an epoch with mainnet', () => {
  it('finds the same bytes equal and counts what moved, clocks left out', async () => {
    const r = await compare(EPOCH, EPOCH)
    expect(r.differences).toEqual([])
    expect(r.entries).toBe(r.equal)
    expect([r.moved, r.movedEqual]).toEqual([3, 3])
    expect(r.epochRan).toBe(true)
    expect(r.wholeBlock).toEqual({ keys: 4, equal: 4, differing: {} })
  })

  it.each([
    ['another value', { ...EPOCH, [key('Incentive', net)]: '0x09' }, 'Incentive'],
    ['a row only the fork has', { ...EPOCH, [key('Bonds', net, u16le(3))]: '0x01' }, 'Bonds'],
    ['a row only mainnet has', omit(EPOCH, key('Weights', net, u16le(0))), 'Weights'],
    [
      'a payout only mainnet has',
      omit(EPOCH, key('AlphaDividendsPerSubnet', net, ALICE)),
      'AlphaDividendsPerSubnet',
    ],
    ['another clock', { ...EPOCH, [key('PendingOwnerCut', net)]: '0x01' }, 'PendingOwnerCut'],
  ])('reports %s', async (_, ours, name) => {
    const r = await compare(ours, EPOCH)
    expect(r.differences.map((d) => d.name)).toEqual([name])
    expect(r.equal).toBe(r.entries - 1)
  })

  it('says when mainnet put the epoch off, although every value is the same', async () => {
    const putOff = { ...BEFORE, [key('BlocksSinceLastStep', net)]: '0x6801000000000000' }
    const r = await compare(putOff, putOff)
    expect(r.differences).toEqual([])
    expect(r.epochRan).toBe(false)
  })

  it('stops when a name we read is gone, and leaves one out only where old runtimes lacked it', async () => {
    const gamma = ['SubtensorModule.PendingGammaEmission']
    await expect(async () => compare(EPOCH, EPOCH, ['SubtensorModule.StakeWeight'])).rejects.toThrow(
      /runtime 601 changed what we read: it has no StakeWeight/,
    )
    await expect(async () => compare(EPOCH, EPOCH, gamma)).rejects.toThrow(Integrity)
    const old = await compare(EPOCH, EPOCH, gamma, 486)
    expect(old.absent).toEqual(['PendingGammaEmission'])
    expect(old.entries).toBe((await compare(EPOCH, EPOCH)).entries - 1)
  })
})

function omit(state: State, k: string): State {
  const { [k]: _, ...rest } = state
  return rest
}
