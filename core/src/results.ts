import { hexToU8a } from '@polkadot/util'
import type { Built, Fork } from './engine.ts'
import { stored } from './engine.ts'
import { type Guard, OfflineRead } from './guard.ts'
import { mechanismIndexes, RUNTIME_CODE, toNumber, u16le } from './keys.ts'
import { checkNames } from './names.ts'
import type { Hex } from './store.ts'
import { answered, MAP_LENGTH } from './store.ts'

/** What an epoch decides for one subnet. This is the set every proof compares, value by value. */
export const RESULT_SET = {
  slots: [
    'Incentive',
    'Dividends',
    'Emission',
    'Consensus',
    'ConsensusByMechanism',
    'ValidatorTrust',
    'ValidatorPermit',
    'Active',
    'StakeWeight',
    'LastUpdate',
  ],
  matrices: ['Weights', 'Bonds'],
  payouts: ['AlphaDividendsPerSubnet', 'RootAlphaDividendsPerSubnet'],
  clocks: [
    'LastEpochBlock',
    'SubnetEpochIndex',
    'BlocksSinceLastStep',
    'LastMechansimStepBlock',
    'MinerBurned',
    'PendingServerEmission',
    'PendingValidatorEmission',
    'PendingRootAlphaDivs',
    'PendingOwnerCut',
    'PendingGammaEmission',
  ],
} as const
const COMPARED: readonly string[] = [
  ...Object.values(RESULT_SET).flat(),
  ...['TotalHotkeyAlpha', 'SubnetOwnerHotkey', 'SubnetworkN', 'Keys', 'MechanismCountCurrent'],
]
/** every storage entry a report or a proof reads by name */
export const READ_NAMES: readonly string[] = [
  ...COMPARED,
  ...['SubnetOwner', 'Owner', 'Delegates', 'Tempo', 'SubnetAlphaOutEmission', 'SubnetEmissionWeights'],
  ...['SubnetGammaEmission', 'SubnetEpochConsensus', 'ActivityCutoffFactorMilli', 'PendingEpochAt'],
  ...['CommitRevealWeightsEnabled', 'LastRateLimitedBlock', 'AdminFreezeWindow', 'TransactionKeyLastBlock'],
]
const MINER_PAY = 'event IncentiveAlphaEmittedToMiners'

export interface Difference {
  name: string
  key: Hex
  fork: Hex | null
  mainnet: Hex | null
}
export interface Comparison {
  netuid: number
  block: number
  /** values compared, and how many are the same bytes */
  entries: number
  equal: number
  /** values this epoch changed on mainnet (clocks left out), and how many of those are the same bytes */
  moved: number
  movedEqual: number
  differences: Difference[]
  /** storage the result set names that this runtime does not have */
  absent: string[]
  /** every key the fork's block wrote, for all subnets */
  /** did mainnet run this subnet's epoch in this block? The chain runs two at most and puts off the rest. */
  epochRan: boolean
  wholeBlock: WholeBlock
}
export interface WholeBlock {
  keys: number
  equal: number
  differing: Record<string, number>
}

/** reads values as they are at one mainnet block */
class Reader {
  readonly guard: Guard
  readonly hash: Hex
  #kv = new Map<Hex, Hex | null>()
  constructor(guard: Guard, hash: Hex) {
    this.guard = guard
    this.hash = hash
  }
  async load(keys: Hex[]): Promise<void> {
    const todo = [...new Set(keys)].filter((k) => !this.#kv.has(k))
    const parts = Array.from({ length: Math.ceil(todo.length / 1000) }, (_, i) =>
      todo.slice(i * 1000, (i + 1) * 1000),
    )
    await Promise.all(
      parts.map(async (part) => {
        const r = await this.guard.send('state_queryStorageAt', [part, this.hash])
        const got = new Map<Hex, Hex | null>(r[0]?.changes ?? [])
        for (const k of part) {
          // a trimmed snapshot leaves out what it does not hold: the caller may then ask a node
          if (this.guard.partial && !got.has(k))
            throw new OfflineRead(`the snapshot does not hold the key ${k}`, k)
          this.#kv.set(k, answered(got, k))
        }
      }),
    )
  }
  get(key: Hex): Hex | null {
    const v = this.#kv.get(key)
    if (v === undefined) throw new Error(`not loaded: ${key}`)
    return v
  }
  async keysUnder(prefix: Hex): Promise<Hex[]> {
    const out: Hex[] = []
    for (;;) {
      const page: Hex[] = await this.guard.send('state_getKeysPaged', [
        prefix,
        1000,
        out.at(-1) ?? prefix,
        this.hash,
      ])
      for (const k of page) out.push(k)
      if (page.length < 1000) return out
    }
  }
}

const minerPay = (f: Fork, raw: Hex | null, netuid: number): Hex[] =>
  [...f.registry.createType('Vec<EventRecord>', hexToU8a(raw ?? '0x00'))]
    .map((r: any) => r.event)
    .filter((e: any) => e.section === 'subtensorModule' && e.method === 'IncentiveAlphaEmittedToMiners')
    .filter((e: any) => mechanismIndexes(netuid, 16).includes(Number(e.data[0])))
    .map((e: any) => e.toHex())

/** Compare the fork's block with the block mainnet finalized, byte for byte. */
export async function compareEpoch(
  f: Fork,
  netuid: number,
  built: Built,
  mainnetHash: Hex,
): Promise<Comparison> {
  const after = new Reader(f.guard, mainnetHash)
  const before = f.store
  const fork = (key: Hex) => stored(built.layer, key)
  const sub = u16le(netuid)
  const single = async (name: string) => (f.has(name) ? before.get(f.entry(name).key(sub)) : null)
  const mechanisms = toNumber(await single('MechanismCountCurrent')) || 1
  const list: { name: string; key: Hex; clock: boolean }[] = []
  const absent = checkNames(f, COMPARED, { event: false })
  const hotkeys = new Set<Hex>()
  const each = (names: readonly string[], fn: (name: string, index: number) => void | Promise<void>) =>
    Promise.all(
      names.flatMap((name) => {
        if (!f.has(name)) return []
        const indexes = f.entry(name).parts[0] === 'mech' ? mechanismIndexes(netuid, mechanisms) : [netuid]
        return indexes.map((i) => fn(name, i))
      }),
    )
  await each(
    RESULT_SET.slots,
    (name, i) => void list.push({ name, key: f.entry(name).key(u16le(i)), clock: false }),
  )
  await each(
    RESULT_SET.clocks,
    (name, i) => void list.push({ name, key: f.entry(name).key(u16le(i)), clock: true }),
  )
  await each([...RESULT_SET.matrices, ...RESULT_SET.payouts], async (name, i) => {
    const prefix = f.entry(name).under(u16le(i))
    const keys = new Set(await after.keysUnder(prefix))
    const map = prefix.slice(0, MAP_LENGTH)
    for (
      let k = await built.layer.findNextKey(map, prefix);
      k?.startsWith(prefix);
      k = await built.layer.findNextKey(map, k)
    ) {
      keys.add(k)
    }
    for (const key of keys) {
      list.push({ name, key, clock: false })
      if (name.endsWith('DividendsPerSubnet')) hotkeys.add(`0x${key.slice(-64)}`)
    }
  })
  const owner = await single('SubnetOwnerHotkey')
  if (owner) hotkeys.add(owner)
  for (let uid = 0; uid < toNumber(await single('SubnetworkN')); uid++) {
    const h = await fork(f.entry('Keys').key(sub, u16le(uid)))
    if (h) hotkeys.add(h)
  }
  for (const h of hotkeys) {
    list.push({
      name: 'TotalHotkeyAlpha',
      key: f.entry('TotalHotkeyAlpha').key(hexToU8a(h), sub),
      clock: false,
    })
  }

  const events = f.entry('System.Events').key()
  const wrote = writtenKeys(built)
  // the counter grows in every block and goes back to 0 only when the epoch runs
  const sinceEpoch = f.entry('BlocksSinceLastStep').key(sub)
  await after.load([...list.map((x) => x.key), ...wrote, events, sinceEpoch])
  await before.loadKeys(list.map((x) => x.key))

  const out: Comparison = {
    netuid,
    block: built.number,
    entries: 0,
    equal: 0,
    moved: 0,
    movedEqual: 0,
    differences: [],
    absent,
    epochRan: toNumber(after.get(sinceEpoch)) === 0,
    wholeBlock: { keys: 0, equal: 0, differing: {} },
  }
  const count = (same: boolean, moved: boolean, difference: Difference) => {
    out.entries++
    if (same) out.equal++
    else out.differences.push(difference)
    if (moved) out.moved++
    if (moved && same) out.movedEqual++
  }
  for (const { name, key, clock } of list) {
    const ours = await fork(key)
    const theirs = after.get(key)
    count(ours === theirs, !clock && theirs !== (await before.get(key)), {
      name,
      key,
      fork: ours,
      mainnet: theirs,
    })
  }
  const ours = minerPay(f, await fork(events), netuid).join()
  const theirs = minerPay(f, after.get(events), netuid).join()
  count(ours === theirs, theirs !== '', { name: MINER_PAY, key: events, fork: ours, mainnet: theirs })

  out.wholeBlock = await compareWritten(f, built, after)
  return out
}

/** Every key the fork's block wrote, for all subnets, against the same key on mainnet. */
async function compareWritten(f: Fork, built: Built, after: Reader): Promise<WholeBlock> {
  const wrote = writtenKeys(built)
  await after.load(wrote)
  const out: WholeBlock = { keys: wrote.length, equal: 0, differing: {} }
  for (const key of wrote) {
    if ((await stored(built.layer, key)) === after.get(key)) {
      out.equal++
      continue
    }
    const name = f.byPrefix.get(key.slice(0, MAP_LENGTH))?.full ?? key
    out.differing[name] = (out.differing[name] ?? 0) + 1
  }
  return out
}
const writtenKeys = (built: Built): Hex[] => [...built.diff.keys()].filter((k) => k !== RUNTIME_CODE)

/** Compare a block without looking at one subnet: for blocks in which no epoch is of interest. */
export const compareBlock = (f: Fork, built: Built, mainnetHash: Hex): Promise<WholeBlock> =>
  compareWritten(f, built, new Reader(f.guard, mainnetHash))
