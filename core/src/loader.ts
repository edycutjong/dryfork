import { hexToU8a, stringToU8a, u8aConcat, u8aToHex } from '@polkadot/util'
import type { Fork } from './engine.ts'
import type { Entry } from './keys.ts'
import {
  compactAt,
  MECHANISM_STEP,
  makeEntry,
  mechanismIndexes,
  stripLength,
  toNumber,
  u16le,
  u32le,
  u64le,
} from './keys.ts'
import type { Layer } from './layer.ts'
import type { Hex } from './store.ts'
import { MAP_LENGTH } from './store.ts'

/** maps the block walks whole and that stay small on mainnet */
const SMALL_MAPS = [
  'TimelockedWeightCommits',
  'RegistrationsThisBlock',
  'SubnetRootSellTao',
  'PendingBasketDeposits',
  'DeferredBasketRates',
  'HasMigrationRun',
  'MechWeightDelegateRetirementQueue',
  'MechWeightDelegatePurgeQueue',
  'MechWeightDelegateMoveQueue',
  'ChildkeyThresholdChecks',
  'Commitments.ChannelTimelockedIndex',
  'Commitments.ChannelMechanismPurgeQueue',
  'Commitments.ChannelSwapPendingHotkeys',
  'Commitments.ChannelNeuronPurgeQueue',
  'Lending.ShortClosedCountedThisBlock',
  'Lending.DebtIndexes',
  'Lending.Schedule',
  'Proxy.LastCallResult',
]
/** the maps an epoch walks for its own subnet; everything else of that subnet is loaded by key */
const WALKED = ['Keys', 'Weights', 'Bonds', 'AlphaDividendsPerSubnet', 'RootAlphaDividendsPerSubnet']
/** single keys the block reads that the metadata does not list: transaction level, pallet versions and markers */
const UNLISTED = [
  '0x3a7472616e73616374696f6e5f6c6576656c3a',
  '0x658faa385070e074c85bf6b568cf05555d7c12a3d71359f242a5e404830b1aee',
  '0x658faa385070e074c85bf6b568cf0555396cec59f418eabc5c59acdbc165c0ab',
  '0x658faa385070e074c85bf6b568cf055530984b521ebd84e7a9bf9b73d555c479',
  '0x658faa385070e074c85bf6b568cf0555227617e20e098645ac670870ccfb3d2e',
  '0x658faa385070e074c85bf6b568cf055517ff1828baa4389efccbdbad59b44bee',
  '0x658faa385070e074c85bf6b568cf0555fa931dd8961d6060849d15bb774f0c77',
  '0x06ab1217c54f732b3c94d7cefb23ba40',
  '0x26aa394eea5630e07c48ae0c9558cef7',
  '0x2013754dd003840aea66b349f8241e25',
]
/**
 * Two maps that were replaced by a second version. The metadata no longer lists them, but runtimes up to v486 look into
 * them for every stake that has not moved yet. v490 no longer does.
 */
const SHARES_MOVED = 490
const [BLAKE, PLAIN] = ['Blake2_128Concat', 'Identity']
const BEFORE_V2: Entry[] = [
  makeEntry('SubtensorModule', 'Alpha', ['acct', 'acct', 'net'], [BLAKE, BLAKE, PLAIN]),
  makeEntry('SubtensorModule', 'TotalHotkeyShares', ['acct', 'net'], [BLAKE, PLAIN]),
]
const ACCOUNT = 32
const palletAccount = (text: string): Uint8Array => {
  const u = new Uint8Array(ACCOUNT)
  u.set(stringToU8a(text))
  return u
}
/** the account that holds root dividends until they are handed out */
export const ESCROW = palletAccount('modlsubtensrbeta/esc')
const subnetAccount = (netuid: number): Uint8Array => {
  const u = palletAccount('modlsubtensr')
  u.set(u16le(netuid), 12)
  return u
}
const PULSE_WINDOW = [-1, 0, 1, 2, 3, 4, 5]

export interface Loaded {
  /** subnets that exist */
  live: number[]
  /** subnets whose epoch runs in the next block */
  due: number[]
  /** subnets where hidden weights are revealed in the next block */
  revealing: number[]
}

/** One slot of a subnet is never read alone: a miss there brings the subnet's other slots in the same request. */
const slotsTogether =
  ({ byPrefix, store }: Fork) =>
  async (key: Hex): Promise<void> => {
    const e = byPrefix.get(key.slice(0, MAP_LENGTH))
    if (e?.parts.length === 2 && ['net', 'mech'].includes(e.parts[0]!) && e.parts[1] === 'u16')
      await store.loadPrefix(key.slice(0, MAP_LENGTH + 4))
  }

/**
 * Loads what the next block will read, by rule, in a few dozen bulk requests: done one by one, those reads take
 * minutes. It only saves time. What it does not foresee is fetched when the runtime asks for it, so a
 * gap here makes a run slower, never wrong.
 */
export async function loadNextBlock(
  f: Fork,
  { layer = f.layer, block = f.block, netuids }: { layer?: Layer; block?: number; netuids?: number[] } = {},
): Promise<Loaded> {
  const { store } = f
  const all = [...f.entries.values(), ...(f.spec < SHARES_MOVED ? BEFORE_V2 : [])]
  store.onMiss ??= slotsTogether(f)
  const next = block + 1
  const at = (key: Hex): Hex | null => {
    const own = layer.changes.get(key)
    return own !== undefined ? own : (store.kv.get(key) ?? null)
  }
  const value = (name: string, ...parts: Uint8Array[]) =>
    f.has(name) ? at(f.entry(name).key(...parts)) : null
  const num = (name: string, netuid: number) => toNumber(value(name, u16le(netuid)))
  const under = (prefix: Hex): Hex[] => {
    const keys = store.under(prefix).filter((k) => !layer.changes.has(k))
    for (const [k, v] of layer.changes) if (v !== null && k.startsWith(prefix)) keys.push(k)
    return keys.sort()
  }

  // 1. which subnets exist; every single value of theirs and of the chain
  await store.loadPrefix(f.entry('NetworksAdded').prefix)
  const live = under(f.entry('NetworksAdded').prefix)
    .filter((k) => at(k) === '0x01')
    .map((k) => toNumber(`0x${k.slice(-4)}`))
    .sort((a, b) => a - b)
  const everySubnet = [...new Set([0, ...live])]
  const subnetSlots = Array.from({ length: Math.max(...everySubnet) + 1 }, (_, i) => i)
  const plain = all.filter(
    (e) => !e.parts.length && !/^(System\.(Events|ExtrinsicData)|Substrate)/.test(e.full),
  )
  const perSubnet = all.filter(
    (e) =>
      e.parts.length === 1 &&
      (e.parts[0] === 'net' ||
        e.parts[0] === 'mech' ||
        (e.parts[0] === 'u16' && e.pallet === 'SubtensorModule')),
  )
  await store.loadKeys([
    ...plain.map((e) => e.key()),
    ...perSubnet.flatMap((e) =>
      subnetSlots.flatMap((i) =>
        (e.parts[0] === 'mech' ? mechanismIndexes(i, 2) : [i]).map((j) => e.key(u16le(j))),
      ),
    ),
  ])
  const epochDue = (i: number): boolean => {
    const tempo = num('Tempo', i)
    const asked = num('PendingEpochAt', i)
    if (i === 0 || tempo === 0) return false
    return (
      (asked > 0 && next >= asked) ||
      num('BlocksSinceLastStep', i) > tempo ||
      next - num('LastEpochBlock', i) >= tempo
    )
  }
  const due = netuids ?? live.filter(epochDue)
  const mechanisms = (i: number) => num('MechanismCountCurrent', i) || 1

  // 2. small maps whole, and the maps each due epoch walks
  const childQueue = f.has('PendingChildKeys') ? [f.entry('PendingChildKeys').under(u16le(0))] : []
  await Promise.all([
    store.loadKeys(UNLISTED),
    ...childQueue.map((p) => store.loadPrefix(p)),
    ...SMALL_MAPS.filter((m) => f.has(m)).map((m) => store.loadPrefix(f.entry(m).prefix)),
  ])
  const indexes = (e: Entry, i: number) => (e.parts[0] === 'mech' ? mechanismIndexes(i, mechanisms(i)) : [i])
  await Promise.all(
    due.flatMap((i) =>
      WALKED.filter((m) => f.has(m)).flatMap((m) => {
        const e = f.entry(m)
        return indexes(e, i).map((j) => store.loadPrefix(e.under(u16le(j))))
      }),
    ),
  )
  const perSlot = all.filter(
    (e) =>
      e.parts.length === 2 &&
      (e.parts[0] === 'net' || e.parts[0] === 'mech') &&
      ['u16', 'u64', 'mid'].includes(e.parts[1]!),
  )
  const second = (e: Entry, i: number): Uint8Array[] => {
    if (e.parts[1] === 'mid') return [0, 1, 2].map((m) => new Uint8Array([m]))
    if (e.parts[1] === 'u16') return Array.from({ length: num('SubnetworkN', i) + 1 }, (_, uid) => u16le(uid))
    const epoch = num('SubnetEpochIndex', i)
    return [-3, -2, -1, 0, 1].filter((d) => epoch + d >= 0).map((d) => u64le(epoch + d))
  }
  await store.loadKeys(
    due.flatMap((i) =>
      perSlot.flatMap((e) =>
        (e.parts[0] === 'mech' ? mechanismIndexes(i, 2) : [i]).flatMap((j) =>
          second(e, i).map((s) => e.key(u16le(j), s)),
        ),
      ),
    ),
  )

  // 3. hidden weights that open in this block, and who sent them
  const commits: { netuid: number; epoch: number; who: Hex; round: bigint }[] = []
  if (f.has('TimelockedWeightCommits')) {
    const e = f.entry('TimelockedWeightCommits')
    for (const key of under(e.prefix)) {
      // Twox64Concat(index u16), Twox64Concat(epoch u64)
      const index = toNumber(`0x${key.slice(MAP_LENGTH + 16, MAP_LENGTH + 20)}`)
      const epoch = toNumber(`0x${key.slice(-16)}`)
      const data = hexToU8a(at(key)!)
      const view = new DataView(data.buffer, data.byteOffset, data.length)
      let [o, count] = compactAt(data, 0)
      for (; count > 0; count--) {
        const who = u8aToHex(data.subarray(o, o + ACCOUNT))
        const [start, length] = compactAt(data, o + ACCOUNT + 8)
        o = start + length
        commits.push({ netuid: index % MECHANISM_STEP, epoch, who, round: view.getBigUint64(o, true) })
        o += 8
      }
    }
  }
  const pulse = (round: number | bigint): Hex[] =>
    f.has('Drand.Pulses') && round >= 0 ? [f.entry('Drand.Pulses').key(u64le(round))] : []
  await store.loadKeys(commits.flatMap((c) => pulse(c.round)))
  const revealers = new Map<number, Set<Hex>>()
  for (const c of commits) {
    const wait = value('RevealPeriodEpochs', u16le(c.netuid)) ? num('RevealPeriodEpochs', c.netuid) : 1
    const current = num('SubnetEpochIndex', c.netuid) + (due.includes(c.netuid) || epochDue(c.netuid) ? 1 : 0)
    if (c.epoch !== current - wait || !pulse(c.round).some((k) => at(k))) continue
    if (!revealers.has(c.netuid)) revealers.set(c.netuid, new Set())
    revealers.get(c.netuid)!.add(c.who)
  }
  const revealing = [...revealers.keys()]

  // 4. the people: hotkeys, their parents and children, the coldkeys behind them, where rewards are staked
  const own = all.filter((e) => e.pallet === 'SubtensorModule')
  const isPair = (e: Entry) => e.parts.length === 2 && e.parts.includes('acct') && e.parts.includes('net')
  const perAccountAndSubnet = own.filter(isPair)
  const perAccount = own.filter((e) => e.parts.length === 1 && e.parts[0] === 'acct')
  const perStake = own.filter(
    (e) =>
      e.parts.length === 3 && e.parts.includes('net') && e.parts.filter((p) => p === 'acct').length === 2,
  )
  const pairKey = (e: Entry, who: Uint8Array, i: number) =>
    e.parts[0] === 'acct' ? e.key(who, u16le(i)) : e.key(u16le(i), who)
  const stakeKey = (e: Entry, hot: Uint8Array, cold: Uint8Array, i: number) => {
    const accounts = [hot, cold]
    return e.key(...e.parts.map((p) => (p === 'net' ? u16le(i) : accounts.shift()!)))
  }
  const cohorts = new Map<number, Set<Hex>>()
  const cohort = (i: number) => cohorts.get(i) ?? cohorts.set(i, new Set()).get(i)!
  const busy = [...new Set([...due, ...revealing])]
  /** load everything about the accounts that `pick` names, for all busy subnets in shared requests */
  const loadPeople = async (pick: (netuid: number) => Iterable<Hex>) => {
    const keys: Hex[] = []
    for (const i of busy) {
      const known = cohort(i)
      for (const h of pick(i)) {
        if (known.has(h)) continue
        known.add(h)
        const who = hexToU8a(h)
        for (const e of perAccountAndSubnet) keys.push(pairKey(e, who, i), pairKey(e, who, 0))
        for (const e of perAccount) keys.push(e.key(who))
        for (const e of perStake) keys.push(stakeKey(e, who, ESCROW, 0))
      }
    }
    await store.loadKeys(keys)
  }
  await store.loadKeys(
    revealing
      .filter((i) => !due.includes(i))
      .flatMap((i) =>
        second({ parts: ['net', 'u16'] } as unknown as Entry, i).flatMap((uid) => [
          f.entry('Keys').key(u16le(i), uid),
          ...mechanismIndexes(i, 2).map((j) => f.entry('Weights').key(u16le(j), uid)),
        ]),
      ),
  )
  const hotkeys = new Map<number, Set<Hex>>()
  for (const i of busy) {
    const set = new Set(revealers.get(i))
    if (due.includes(i)) for (const k of under(f.entry('Keys').under(u16le(i)))) set.add(at(k)!)
    hotkeys.set(i, set)
  }
  await loadPeople((i) => hotkeys.get(i)!)
  const relatives = (i: number): Set<Hex> => {
    const out = new Set<Hex>()
    for (const h of hotkeys.get(i)!) {
      for (const name of ['ParentKeys', 'ChildKeys']) {
        const v = value(name, hexToU8a(h), u16le(i))
        if (!v) continue
        const data = hexToU8a(v)
        let [o, count] = compactAt(data, 0)
        for (; count > 0; count--) {
          out.add(u8aToHex(data.subarray(o + 8, o + 8 + ACCOUNT)))
          o += 8 + ACCOUNT
        }
      }
    }
    return out
  }
  for (let generation = 0; generation < 2; generation++) {
    for (const i of busy) for (const h of relatives(i)) hotkeys.get(i)!.add(h)
    await loadPeople((i) => hotkeys.get(i)!)
  }
  const stakes: [hot: Hex, cold: Hex, netuid: number][] = []
  await loadPeople((i) => {
    const out = new Set<Hex>()
    if (!due.includes(i)) return out
    const owner = value('SubnetOwner', u16le(i))
    const ownerHotkey = value('SubnetOwnerHotkey', u16le(i))
    if (owner && ownerHotkey) {
      out.add(owner).add(ownerHotkey)
      stakes.push([ownerHotkey, owner, i])
    }
    for (const h of hotkeys.get(i)!) {
      const cold = value('Owner', hexToU8a(h))
      if (!cold) continue
      out.add(cold)
      stakes.push([h, cold, i])
    }
    return out
  })
  if (f.has('AutoStakeDestination')) {
    const direct = [...stakes]
    await loadPeople((i) => {
      const out = new Set<Hex>()
      for (const [, cold, netuid] of direct) {
        const target = netuid === i && value('AutoStakeDestination', hexToU8a(cold), u16le(i))
        if (!target) continue
        out.add(target)
        stakes.push([target, cold, i])
      }
      return out
    })
  }
  await store.loadKeys([
    ...stakes.flatMap(([hot, cold, i]) => perStake.map((e) => stakeKey(e, hexToU8a(hot), hexToU8a(cold), i))),
    ...live.map((i) => f.entry('System.Account').key(subnetAccount(i))),
  ])

  // 5. the validator whose root dividends are handed out next, on every subnet
  if (f.has('PendingBasketDeposits')) {
    const e = f.entry('PendingBasketDeposits')
    const cursor = value('PendingBasketFlushCursor')
    const from = cursor ? stripLength(hexToU8a(cursor)) : e.prefix
    const turn = under(e.prefix).find((k) => k > from)
    if (turn) {
      const who = hexToU8a(`0x${turn.slice(MAP_LENGTH + 32, MAP_LENGTH + 96)}`)
      await store.loadKeys([
        ...everySubnet.flatMap((i) => perAccountAndSubnet.map((p) => pairKey(p, who, i))),
        ...perAccount.map((p) => p.key(who)),
        ...everySubnet.flatMap((i) => perStake.map((p) => stakeKey(p, who, ESCROW, i))),
      ])
      const escrow = perStake.filter((p) => p.parts[2] === 'net')
      await Promise.all(escrow.map((p) => store.loadPrefix(p.under(who, ESCROW))))
    }
  }

  // 6. the slice of root stakes this block sweeps
  const sweep = value('AlphaV2MapLastKey')
  if (sweep && f.has('AlphaV2')) {
    const data = hexToU8a(sweep)
    if (data[0] === 1) {
      const keys = await store.loadRange(f.entry('AlphaV2').prefix, stripLength(data.subarray(1)))
      const onRoot = keys.slice(0, 200).filter((k) => k.endsWith('0000'))
      if (f.has('StakingColdkeys')) {
        await store.loadKeys(
          onRoot.map((k) => f.entry('StakingColdkeys').key(hexToU8a(`0x${k.slice(-68, -4)}`))),
        )
      }
    }
  }

  // 7. clocks: random beacon, scheduler, block hashes
  const lastRound = toNumber(value('Drand.LastStoredRound'))
  const oldestRound = toNumber(value('Drand.OldestStoredRound'))
  await store.loadKeys([
    ...PULSE_WINDOW.flatMap((d) => pulse(lastRound + d)),
    ...[0, 1, 2, 3].flatMap((d) => pulse(oldestRound + d)),
    ...(f.has('Scheduler.Agenda')
      ? [0, 1, 2].map((d) => f.entry('Scheduler.Agenda').key(u32le(block + d)))
      : []),
    ...(f.has('Ethereum.BlockHash')
      ? [-256, -255, -1, 0, 1].map((d) =>
          f.entry('Ethereum.BlockHash').key(u8aConcat(u64le(block + d), new Uint8Array(24))),
        )
      : []),
  ])

  // 8. anything still missing brings its relatives along: a runtime that reads one of a kind reads the others
  const people = () => [...new Set([...cohorts.values()].flatMap((s) => [...s]))]
  const together = slotsTogether(f)
  store.onMiss = async (key) => {
    await together(key)
    const map = key.slice(0, MAP_LENGTH)
    const e = f.byPrefix.get(map) ?? all.find((x) => x.prefix === map)
    if (!e || store.has(key)) return
    const rest = key.slice(MAP_LENGTH)
    if (perAccountAndSubnet.includes(e)) {
      const [who, i] =
        e.parts[0] === 'acct' ? [rest.slice(-68, -4), rest.slice(-4)] : [rest.slice(-64), rest.slice(0, 4)]
      const netuid = toNumber(`0x${i}`)
      await store.loadKeys([
        ...everySubnet.map((n) => pairKey(e, hexToU8a(`0x${who}`), n)),
        ...[...cohort(netuid)].map((h) => pairKey(e, hexToU8a(h), netuid)),
      ])
    } else if (perAccount.includes(e)) {
      await store.loadKeys([
        ...perAccount.map((p) => p.key(hexToU8a(`0x${rest.slice(-64)}`))),
        ...people().map((h) => e.key(hexToU8a(h))),
      ])
    } else if (perStake.includes(e)) {
      // accounts are hashed with Blake2_128Concat (96 characters), subnets are stored as they are (4)
      const accounts: Uint8Array[] = []
      let netuid = 0
      let o = 0
      for (const part of e.parts) {
        const length = part === 'net' ? 4 : 96
        const text = rest.slice(o, o + length)
        o += length
        if (part === 'net') netuid = toNumber(`0x${text}`)
        else accounts.push(hexToU8a(`0x${text.slice(-64)}`))
      }
      const [hot, cold] = accounts as [Uint8Array, Uint8Array]
      await store.loadKeys([
        ...perStake.flatMap((p) => everySubnet.map((n) => stakeKey(p, hot, cold, n))),
        ...perStake.flatMap((p) => [...cohort(netuid)].map((h) => stakeKey(p, hexToU8a(h), cold, netuid))),
      ])
    }
  }
  return { live, due, revealing }
}

/** a call that names more people than this is a list of transfers, not of stakes */
const FEW = 8
/** every account and every subnet a call names, calls inside it too */
function named(value: any, accounts: Set<Hex>, subnets: Set<number>, name = ''): void {
  if (!value || typeof value !== 'object') return
  if (value.section && value.method && value.argsEntries) {
    for (const [arg, inner] of value.argsEntries) named(inner, accounts, subnets, arg)
    return
  }
  const type = value.toRawType?.() ?? ''
  if (type === 'AccountId') accounts.add(value.toHex())
  else if (type === 'u16' && /netuid/i.test(name)) subnets.add(value.toNumber())
  else if (type.startsWith('{"_enum"')) named(value.value, accounts, subnets, name)
  else if (value.isSome) named(value.unwrap(), accounts, subnets, name)
  else if (Array.isArray(value) && value.length <= 1000)
    for (const inner of value) named(inner, accounts, subnets, name)
}

/**
 * Loads what a block's transactions read about the people and subnets they name. One by one, those reads are hundreds of
 * requests. Like `loadNextBlock` it only saves time and requests: what it misses is fetched when it is asked for.
 */
export async function loadForTransactions(f: Fork, extrinsics: Hex[]): Promise<void> {
  const { store } = f
  const all = [...f.entries.values()]
  const calls: { people: Set<Hex>; subnets: Set<number> }[] = []
  const births: number[] = []
  for (const raw of extrinsics) {
    const tx: any = f.registry.createType('Extrinsic', raw)
    const call = { people: new Set<Hex>(), subnets: new Set<number>([0]) }
    if (tx.isSigned) named(tx.signer, call.people, call.subnets)
    if (tx.isSigned && tx.era.isMortalEra) births.push(tx.era.asMortalEra.birth(f.block))
    named(tx.method, call.people, call.subnets)
    calls.push(call)
  }
  const ofOne = all.filter((e) => e.parts.length === 1 && e.parts[0] === 'acct')
  const ofPair = all.filter(
    (e) =>
      e.parts.length === 2 && e.parts.includes('acct') && ['net', 'mech'].some((p) => e.parts.includes(p)),
  )
  const ofStake = all.filter(
    (e) =>
      e.parts.length === 3 && e.parts.includes('net') && e.parts.filter((p) => p === 'acct').length === 2,
  )
  const about = () =>
    calls.flatMap(({ people, subnets }) =>
      [...people].flatMap((h) => {
        const who = hexToU8a(h)
        return [
          ...ofOne.map((e) => e.key(who)),
          ...[...subnets].flatMap((n) =>
            ofPair.map((e) => (e.parts[0] === 'acct' ? e.key(who, u16le(n)) : e.key(u16le(n), who))),
          ),
        ]
      }),
    )
  await store.loadKeys([...about(), ...births.map((b) => f.entry('System.BlockHash').key(u32le(b)))])
  // the owners behind the hotkeys, and the stakes between those one call names
  for (const { people } of calls)
    for (const h of [...people]) {
      const cold = store.kv.get(f.entry('Owner').key(hexToU8a(h)))
      if (cold) people.add(cold)
    }
  const stakes = calls
    .filter(({ people }) => people.size <= FEW)
    .flatMap(({ people, subnets }) =>
      [...people].flatMap((a) =>
        [...people].flatMap((b) =>
          [...subnets].flatMap((n) =>
            ofStake.map((e) => {
              const two = [a, b]
              return e.key(...e.parts.map((p) => (p === 'net' ? u16le(n) : hexToU8a(two.shift()!))))
            }),
          ),
        ),
      ),
    )
  await store.loadKeys([...about(), ...stakes])
  const slots = new Set(calls.flatMap(({ subnets }) => [...subnets]).filter((n) => n > 0))
  await Promise.all([...slots].map((n) => store.loadPrefix(f.entry('Keys').under(u16le(n)))))
}

/**
 * The light version for trying one call: every single value of the chain and of one subnet. A call may also walk a map
 * over all subnets, so a miss in such a map brings the whole of it.
 */
export async function loadForCall(f: Fork, netuid: number): Promise<void> {
  const { store } = f
  const bySubnet = (e: Entry) =>
    e.parts.length === 1 && ['net', 'mech', 'u16'].includes(e.parts[0]!) && e.pallet !== 'Commitments'
  const all = [...f.entries.values()].filter(
    (e) => !/^(System\.(Events|ExtrinsicData)|Substrate)/.test(e.full),
  )
  await Promise.all([
    store.loadKeys([
      ...UNLISTED,
      ...all.filter((e) => !e.parts.length).map((e) => e.key()),
      ...all.filter(bySubnet).map((e) => e.key(u16le(netuid))),
    ]),
    store.loadPrefix(f.entry('NetworksAdded').prefix),
  ])
  const subnets = store.under(f.entry('NetworksAdded').prefix).map((k) => hexToU8a(`0x${k.slice(-4)}`))
  const together = slotsTogether(f)
  store.onMiss = async (key) => {
    const e = f.byPrefix.get(key.slice(0, MAP_LENGTH))
    if (e && bySubnet(e)) await store.loadKeys(subnets.map((n) => e.key(n)))
    await together(key)
  }
}
