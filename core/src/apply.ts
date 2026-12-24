import { hexToU8a, u8aConcat, u8aToHex } from '@polkadot/util'
import type { Edit } from './calls.ts'
import { applyCall, editOf, storageName } from './calls.ts'
import type { Change, Setting, WeightRow } from './change.ts'
import { SPLIT_PARTS } from './change.ts'
import type { Fork } from './engine.ts'
import { ask, blockOn, effective, stored } from './engine.ts'
import { ChainRefused, NothingToMeasure, Usage } from './errors.ts'
import {
  boolList,
  compactAt,
  compactOf,
  MECHANISM_STEP,
  mechanismIndexes,
  toBig,
  toNumber,
  u16List,
  u16le,
  u64List,
  u64le,
} from './keys.ts'
import type { Layer } from './layer.ts'
import type { Pots, Split } from './pots.ts'
import { divideAgain, newSplit, potEdits, readPots, readSplit } from './pots.ts'
import type { Hex } from './store.ts'

/** The published development key "//Alice". Everybody knows its secret, so it can never hold anything. */
export const ALICE: Hex = '0xd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d'
const RAO = 1_000_000_000n
/** transaction type 8: the split between mechanisms has its own timer */
const MECHANISM_EMISSION = 8
const ZERO = `0x${'00'.repeat(8)}`
const TIMELOCKED = 'TimelockedWeightCommits'

/** Two starting points for the epoch block. They differ by the change under test and nothing else. */
export class Branches {
  readonly f: Fork
  control: Layer
  changed: Layer
  /** every write that is ours and not the chain's */
  readonly edits: Edit[] = []
  /** what the change under test wrote */
  readonly wrote: Edit[] = []
  /** entries hidden from an owner's call only, beside its timers: used when a real change is made again */
  putAside: Lift[] = []

  constructor(f: Fork, start: Layer = f.layer) {
    this.f = f
    this.control = start
    this.changed = start
  }

  async applyToBoth(label: string, key: Hex, value: Hex | null): Promise<void> {
    this.edits.push(await editOf(this.f, this.control, label, key, value, 'both'))
    this.control = this.control.fork([[key, value]])
    this.changed = this.changed.fork([[key, value]])
  }

  async applyToChanged(label: string, key: Hex, value: Hex | null): Promise<void> {
    this.edits.push(await editOf(this.f, this.changed, label, key, value, 'changed'))
    this.changed = this.changed.fork([[key, value]])
  }

  /** a call from any address, on the changed side, with some entries put aside while it runs */
  async callOnChanged(
    what: string,
    { from, call, lift = [] }: { from: Hex; call: any; lift?: Lift[] },
    hint?: (reason: string) => string,
  ): Promise<[Hex, Hex | null][]> {
    for (const { label, key, value } of lift) {
      const edit = await editOf(this.f, this.changed, label, key, value, 'one call')
      if (edit.before !== edit.after) this.edits.push(edit)
    }
    const { error, wrote } = await applyCall(this.f, this.changed, {
      from,
      call,
      lift: lift.map(({ key, value }) => [key, value] as const),
    })
    if (error) throw new ChainRefused(what, error, hint?.(error))
    const lifted = new Map(lift.map(({ key, value }) => [key, value]))
    // an entry put aside comes back unless the call wrote it itself
    const kept = wrote.filter(([k, v]) => !(lifted.has(k) && lifted.get(k) === v))
    for (const [key, value] of kept)
      this.wrote.push({
        label: what,
        name: storageName(this.f, key),
        key,
        before: await stored(this.changed, key),
        after: value,
        branch: 'changed',
      })
    this.changed = this.changed.fork(kept)
    return kept
  }
}

/** Did the call write anything but its fee and the clock that remembers it? Setting the value in force again changes nothing. */
export const changesNothing = (f: Fork, wrote: readonly Edit[]): boolean =>
  wrote
    .filter((w) => w.name.startsWith('SubtensorModule.') && !w.name.endsWith('LastRateLimitedBlock'))
    .every((w) => (w.before ?? f.entries.get(w.name)?.fallback ?? null) === w.after)

export interface Lift {
  label: string
  key: Hex
  value: Hex | null
}

export interface OwnerCall {
  from: Hex
  call: any
  /** the entry that remembers when the owner last changed this; null for calls only root can send */
  timer: Hex | null
  /** which wait follows: the split's own, the mechanisms' own, or a number of tempos */
  wait: 'split' | 'mechanisms' | 'tempos' | null
}

const enumKey = (f: Fork, netuid: number, name: string): Hex => {
  const e = f.entry('LastRateLimitedBlock')
  const type = f.registry.createLookupType(e.keyTypeId)
  return e.key(f.registry.createType(type, { OwnerHyperparamUpdate: [netuid, name] }).toU8a())
}

/** the address that owns the subnet */
export async function ownerOf(f: Fork, layer: Layer, netuid: number): Promise<Hex> {
  const owner = await stored(layer, f.entry('SubnetOwner').key(u16le(netuid)))
  if (!owner) throw new Usage(`subnet ${netuid} has no owner`)
  return owner
}

const admin = async (f: Fork, name: string) => {
  const call = (await f.base.meta).tx.adminUtils?.[name]
  if (!call) throw new Usage(`runtime ${f.spec} has no call adminUtils.${name}`)
  return call as (...args: unknown[]) => any
}

export async function settingCall(
  f: Fork,
  layer: Layer,
  netuid: number,
  setting: Setting,
  value: unknown,
): Promise<OwnerCall> {
  const call = (await admin(f, setting.call))(netuid, ...setting.args(value))
  if (setting.sender === 'root') {
    const root = await stored(layer, f.entry('Sudo.Key').key())
    if (!root) throw new Usage(`${setting.name} can only be set by root, and this chain has no root key`)
    return { from: root, call: (await f.base.meta).tx.sudo!.sudo!(call), timer: null, wait: null }
  }
  const from = await ownerOf(f, layer, netuid)
  if (setting.timer) return { from, call, timer: enumKey(f, netuid, setting.timer), wait: 'tempos' }
  const timer = f
    .entry('TransactionKeyLastBlock')
    .key(hexToU8a(from), u16le(netuid), u16le(MECHANISM_EMISSION))
  return { from, call, timer, wait: 'mechanisms' }
}

export async function splitCall(f: Fork, layer: Layer, netuid: number, next: Split): Promise<OwnerCall> {
  const call = (await admin(f, 'sudoSetSubnetEmissionWeights'))(
    netuid,
    SPLIT_PARTS.map((_, i) => i),
    SPLIT_PARTS.map((p) => next[p].toString()),
  )
  const from = await ownerOf(f, layer, netuid)
  return { from, call, timer: enumKey(f, netuid, 'EmissionWeights'), wait: 'split' }
}

/** The two timers that would block the question and not the answer, put aside for one call. */
export const timersOf = (f: Fork, netuid: number, timer: Hex | null): Lift[] => [
  {
    label: 'freeze window before an epoch, off for this call',
    key: f.entry('AdminFreezeWindow').key(),
    value: '0x0000',
  },
  {
    label: 'pending epoch, hidden for this call',
    key: f.entry('PendingEpochAt').key(u16le(netuid)),
    value: ZERO,
  },
  ...(timer
    ? [{ label: "wait since the owner's last change, off for this call", key: timer, value: null }]
    : []),
]

/** the entries that hold weights nobody can read yet, for all mechanisms of a subnet */
export async function hiddenWeights(f: Fork, layer: Layer, netuid: number): Promise<Hex[]> {
  const out: Hex[] = []
  if (!f.has(TIMELOCKED)) return out
  const mechanisms = toNumber(await effective(f, layer, 'MechanismCountCurrent', u16le(netuid))) || 1
  for (const i of mechanismIndexes(netuid, mechanisms)) {
    const prefix = f.entry(TIMELOCKED).under(u16le(i))
    for (let cursor = prefix; ; ) {
      const page = await layer.getKeysPaged(prefix, 1000, cursor)
      out.push(...page)
      if (page.length < 1000) break
      cursor = page.at(-1)!
    }
  }
  return out
}

/** senders in a list of hidden weights: account, block u64, sealed bytes, round u64 */
export function withoutSender(raw: Hex, who: Hex): { raw: Hex | null; removed: number } {
  const u = hexToU8a(raw)
  let [o, count] = compactAt(u, 0)
  const keep: Uint8Array[] = []
  const total = count
  for (; count > 0; count--) {
    const from = o
    const [start, length] = compactAt(u, o + 40)
    o = start + length + 8
    if (u8aToHex(u.subarray(from, from + 32)) !== who) keep.push(u.subarray(from, o))
  }
  return {
    raw: keep.length ? u8aToHex(u8aConcat(compactOf(keep.length), ...keep)) : null,
    removed: total - keep.length,
  }
}

/** blocks after which a validator that set no weights is left out */
export async function activityCutoff(f: Fork, layer: Layer, netuid: number): Promise<number> {
  const tempo = toNumber(await effective(f, layer, 'Tempo', u16le(netuid)))
  const factor = toNumber(await effective(f, layer, 'ActivityCutoffFactorMilli', u16le(netuid)))
  return Math.max(1, Math.floor((factor * tempo) / 1000))
}

export interface SplitApplied {
  old: Split
  next: Split
  before: Pots
  after: Pots
  /** the owner's call alone, for the chain's own answer on the next block */
  wrote: [Hex, Hex | null][]
}

const hotkeyOf = async (f: Fork, layer: Layer, netuid: number, uid: number): Promise<Hex> => {
  const hotkey = await stored(layer, f.entry('Keys').key(u16le(netuid), u16le(uid)))
  if (hotkey) return hotkey
  const slots = toNumber(await stored(layer, f.entry('SubnetworkN').key(u16le(netuid))))
  throw new Usage(`subnet ${netuid} has no slot ${uid}: its slots are 0 to ${slots - 1}`)
}

export interface Placing {
  /** the block whose epoch this is about */
  epochBlock?: number
  /** the block the change is placed after */
  now?: number
  /** false when the chain itself will fill the pots under the new split */
  dividePots?: boolean
}

/** Put the change in place on the changed side, before the epoch block. */
export async function applyChange(
  b: Branches,
  netuid: number,
  change: Change,
  { epochBlock = b.f.block + 1, now = b.f.block, dividePots = true }: Placing = {},
): Promise<SplitApplied | undefined> {
  const { f } = b
  if (change.kind === 'setting') {
    const { setting, value } = change
    const { from, call, timer } = await settingCall(f, b.changed, netuid, setting, value)
    const waiting = setting.name === 'epoch_consensus' ? await hiddenWeights(f, b.changed, netuid) : []
    const lift = [...timersOf(f, netuid, timer), ...b.putAside]
    await b.callOnChanged(change.text, { from, call, lift }, () =>
      waiting.length
        ? 'The mode cannot change while hidden weights wait to be revealed, and some always wait on a subnet with commit-reveal on; mainnet would refuse this call too'
        : `Accepted values: ${setting.accepts}`,
    )
    return
  }
  if (change.kind === 'split') return applySplit(b, netuid, change, dividePots)
  if (change.kind === 'silence') return void (await applySilence(b, netuid, change, epochBlock))
  if (change.kind === 'stake') return void (await applyStake(b, netuid, change))
  for (const row of change.rows) await applyWeights(b, netuid, row, now)
}

async function applySplit(
  b: Branches,
  netuid: number,
  change: Extract<Change, { kind: 'split' }>,
  dividePots: boolean,
): Promise<SplitApplied> {
  const { f } = b
  const { split: old, gamma } = await readSplit(f, b.changed, netuid)
  const next = newSplit(old, gamma, change.parts)
  const { from, call, timer } = await splitCall(f, b.changed, netuid, next)
  const send = () => b.callOnChanged(change.text, { from, call, lift: timersOf(f, netuid, timer) })
  if (!dividePots) {
    const pots = await readPots(f, b.changed, netuid)
    return { old, next, before: pots, after: pots, wrote: await send() }
  }
  const lastEpoch = toNumber(await stored(b.changed, f.entry('LastEpochBlock').key(u16le(netuid))))
  const lastChange = toNumber(await stored(b.changed, timer!))
  // a call in the epoch's own block lands after the pot was emptied, so that pot has one split
  if (lastChange > lastEpoch) {
    const tempo = toNumber(await effective(f, b.changed, 'Tempo', u16le(netuid)))
    throw new NothingToMeasure(
      `this pot was filled under two splits: the owner changed it in block ${lastChange}, after the epoch in block ${lastEpoch}. The first epoch with one split is due about block ${lastEpoch + 2 * tempo}. Until then: --mode tempo`,
    )
  }
  const before = await readPots(f, b.changed, netuid)
  const { total, pots: after } = divideAgain(before, old, next)
  const perBlock = toBig(await stored(b.changed, f.entry('SubnetAlphaOutEmission').key(u16le(netuid))))
  const blocks = BigInt(f.block - lastEpoch)
  const off = total - perBlock * blocks
  if ((off < 0n ? -off : off) * 1000n > total)
    throw new NothingToMeasure(
      `the pots hold ${total} rao of output, but the chain made ${perBlock * blocks} in ${blocks} blocks, so they cannot be divided again`,
    )
  const wrote = await send()
  for (const { pot, key, value } of potEdits(f, netuid, before, after))
    await b.applyToChanged(`${pot} pot, divided again by the new split`, key, value)
  return { old, next, before, after, wrote }
}

async function applySilence(
  b: Branches,
  netuid: number,
  { uid, text }: Extract<Change, { kind: 'silence' }>,
  epochBlock: number,
): Promise<void> {
  const { f } = b
  await hotkeyOf(f, b.changed, netuid, uid)
  const permits = boolList(await stored(b.changed, f.entry('ValidatorPermit').key(u16le(netuid))))
  if (!permits[uid])
    throw new Usage(`slot ${uid} of subnet ${netuid} is not a validator, so it cannot go quiet`)
  const quietSince = epochBlock - (await activityCutoff(f, b.changed, netuid)) - 1
  const mechanisms = toNumber(await effective(f, b.changed, 'MechanismCountCurrent', u16le(netuid))) || 1
  for (const i of mechanismIndexes(netuid, mechanisms)) {
    const key = f.entry('LastUpdate').key(u16le(i))
    const raw = await stored(b.changed, key)
    if (!raw) continue
    const data = hexToU8a(raw).slice()
    const [start, count] = compactAt(data, 0)
    if (uid >= count) continue
    data.set(u64le(Math.max(0, quietSince)), start + 8 * uid)
    await b.applyToChanged(`${text}: last weights of slot ${uid} moved past the cutoff`, key, u8aToHex(data))
  }
}

async function applyStake(
  b: Branches,
  netuid: number,
  change: Extract<Change, { kind: 'stake' }>,
): Promise<void> {
  const { f } = b
  const hotkey = await hotkeyOf(f, b.changed, netuid, change.uid)
  const tx = (await f.base.meta).tx.subtensorModule!
  if (change.rao > 0n) {
    const key = f.entry('System.Account').key(hexToU8a(ALICE))
    const raw = await stored(b.changed, key)
    const account: any = f.registry.createType('AccountInfo', raw ? hexToU8a(raw) : undefined)
    const data = { ...account.data.toJSON(), free: (change.rao + 10n * RAO).toString() }
    const funded = f.registry.createType('AccountInfo', {
      nonce: account.nonce,
      consumers: account.consumers,
      providers: Math.max(1, account.providers.toNumber()),
      sufficients: account.sufficients,
      data,
    })
    await b.applyToBoth('test account funded, so that it can stake', key, funded.toHex())
    await b.callOnChanged(change.text, {
      from: ALICE,
      call: tx.addStake!(hotkey, netuid, change.rao.toString()),
    })
    return
  }
  const cold = await stored(b.changed, f.entry('Owner').key(hexToU8a(hotkey)))
  if (!cold) throw new Usage(`slot ${change.uid} has no coldkey`)
  const price = toBig(
    (await ask(f, blockOn(f, b.changed), 'SwapRuntimeApi_current_alpha_price', [u8aToHex(u16le(netuid))]))
      .result,
  )
  if (price === 0n) throw new NothingToMeasure(`subnet ${netuid} has no price for its alpha`)
  await b.callOnChanged(
    change.text,
    { from: cold, call: tx.removeStake!(hotkey, netuid, ((-change.rao * RAO) / price).toString()) },
    () => `The stake is taken from the coldkey of slot ${change.uid} itself`,
  )
}

async function applyWeights(b: Branches, netuid: number, row: WeightRow, now: number): Promise<void> {
  const { f } = b
  const { validator, mechanism } = row
  const mechanisms = toNumber(await effective(f, b.changed, 'MechanismCountCurrent', u16le(netuid))) || 1
  if (mechanism >= mechanisms)
    throw new Usage(`subnet ${netuid} has no mechanism ${mechanism}: it has ${mechanisms}`)
  const hotkey = await hotkeyOf(f, b.changed, netuid, validator)
  const index = netuid + MECHANISM_STEP * mechanism
  const top = Math.max(...Object.values(row.weights))
  const list = Object.entries(row.weights)
    .map(([uid, share]) => [Number(uid), Math.round((share / top) * 65_535)] as const)
    .filter(([, w]) => w > 0)
    .sort((x, y) => x[0] - y[0])
  for (const [uid] of list) await hotkeyOf(f, b.changed, netuid, uid)
  const text = `weights of validator ${validator}${mechanisms > 1 ? `, mechanism ${mechanism}` : ''}`
  const hidden = toNumber(await effective(f, b.changed, 'CommitRevealWeightsEnabled', u16le(netuid))) === 1
  const permits = boolList(await stored(b.changed, f.entry('ValidatorPermit').key(u16le(netuid))))
  if (!permits[validator])
    throw new NothingToMeasure(
      `slot ${validator} has no validator permit, so the epoch does not count its weights`,
    )
  if (!hidden) {
    const version = await effective(f, b.changed, 'WeightsVersionKey', u16le(netuid))
    await b.callOnChanged(text, {
      from: hotkey,
      call: (await f.base.meta).tx.subtensorModule!.setMechanismWeights!(
        netuid,
        mechanism,
        list.map(([uid]) => uid),
        list.map(([, w]) => w),
        toBig(version).toString(),
      ),
      lift: [
        {
          label: 'wait between two weight updates, off for this call',
          key: f.entry('WeightsSetRateLimit').key(u16le(netuid)),
          value: ZERO,
        },
      ],
    })
    return
  }
  const rowKey = f.entry('Weights').key(u16le(index), u16le(validator))
  const value = u8aToHex(
    u8aConcat(compactOf(list.length), ...list.flatMap(([uid, w]) => [u16le(uid), u16le(w)])),
  )
  // sending hidden weights also marks the validator as active; without that the epoch could pass over the row
  const clock = f.entry('LastUpdate').key(u16le(index))
  const updated = u64List(await stored(b.changed, clock))
  updated[validator] = BigInt(now)
  await b.applyToChanged(
    `validator ${validator} active now, as after sending weights`,
    clock,
    u8aToHex(u8aConcat(compactOf(updated.length), ...updated.map((v) => u64le(v)))),
  )
  await b.applyToChanged(`${text}, written directly because this subnet hides weights first`, rowKey, value)
  const prefix = f.entry(TIMELOCKED).under(u16le(index))
  for (const key of await b.changed.getKeysPaged(prefix, 1000, prefix)) {
    const { raw, removed } = withoutSender((await stored(b.changed, key))!, hotkey)
    if (removed)
      await b.applyToChanged(
        `hidden weights of validator ${validator} removed: they would open in this block and overwrite the row`,
        key,
        raw,
      )
  }
}

/** the validator with the most active stake: who `--silence` is about when nobody is named */
export async function largestValidator(f: Fork, layer: Layer, netuid: number): Promise<number> {
  const stake = u16List(await stored(layer, f.entry('StakeWeight').key(u16le(netuid))))
  const permits = boolList(await stored(layer, f.entry('ValidatorPermit').key(u16le(netuid))))
  const active = boolList(await stored(layer, f.entry('Active').key(u16le(netuid))))
  let best = -1
  stake.forEach((s, uid) => {
    if (permits[uid] && active[uid] && (best < 0 || s > stake[best]!)) best = uid
  })
  if (best < 0) throw new NothingToMeasure(`subnet ${netuid} has no active validator`)
  return best
}
