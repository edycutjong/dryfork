import { hexToU8a } from '@polkadot/util'
import type { SplitApplied } from './apply.ts'
import { applyChange, Branches, changesNothing } from './apply.ts'
import type { Change } from './change.ts'
import { SPLIT_PARTS } from './change.ts'
import type { Built, Cache, Fork } from './engine.ts'
import { buildBlock, effective, stored } from './engine.ts'
import { lastEpoch, plainText } from './epochs.ts'
import { NothingToMeasure } from './errors.ts'
import { Guard } from './guard.ts'
import { boolList, mechanismIndexes, RUNTIME_CODE, toBig, toNumber, u16List, u16le } from './keys.ts'
import type { Layer } from './layer.ts'
import { loadNextBlock } from './loader.ts'
import type { Pay, SlotPay } from './pay.ts'
import { alpha, epochMode, minerPart, paidTo, readPay, validatorsTotal } from './pay.ts'
import type { Pots } from './pots.ts'
import { FILL_TOLERANCE, fillDistance, ONE, percentOf, readPots, readSplit } from './pots.ts'
import type { Checked, EpochFork, Steps } from './prove.ts'
import { checkControl, NoEpoch, openEpoch } from './prove.ts'
import { realCases } from './real-cases.ts'
import { nextStep } from './report.ts'
import type { Alpha, ControlCheck, Report, SlotReport, SlotValues } from './report-types.ts'
import { MOVED_ALPHA, MOVED_PERCENT } from './report-types.ts'
import type { Send } from './send.ts'
import { sendableFrom } from './send.ts'
import type { Hex } from './store.ts'

const SLOT_LISTS = [
  'Incentive',
  'Consensus',
  'ConsensusByMechanism',
  'Dividends',
  'ValidatorTrust',
  'StakeWeight',
] as const
const SLOT_FLAGS = ['ValidatorPermit', 'Active'] as const
const lower = (name: string) => name[0]!.toLowerCase() + name.slice(1)

/** The chain's own stored values for each slot; whether a value is kept per mechanism is read from the metadata. */
async function slotValues(f: Fork, netuid: number, after: Layer, mechanisms: number) {
  const perSubnet: Record<string, (number | boolean)[]> = {}
  const perMechanism: Record<string, number[]>[] = Array.from({ length: mechanisms }, () => ({}))
  for (const name of SLOT_LISTS) {
    if (!f.has(name)) continue
    const e = f.entry(name)
    if (e.parts[0] !== 'mech') perSubnet[lower(name)] = u16List(await stored(after, e.key(u16le(netuid))))
    else
      for (const [m, i] of mechanismIndexes(netuid, mechanisms).entries())
        perMechanism[m]![lower(name)] = u16List(await stored(after, e.key(u16le(i))))
  }
  for (const name of SLOT_FLAGS)
    if (f.has(name)) perSubnet[lower(name)] = boolList(await stored(after, f.entry(name).key(u16le(netuid))))
  return { perSubnet, perMechanism }
}

/** What the epoch paid and stored on one side. */
export interface Side {
  f: Fork
  start: Layer
  built: Built
  pay: Pay
  mode: 'yuma' | 'null'
  mechanisms: number
}

export async function runEpoch(e: EpochFork, f: Fork, start: Layer): Promise<Side> {
  const { netuid, real } = e
  const built = await buildBlock(f, { number: f.block, hash: f.hash, layer: start }, { like: real })
  return {
    f,
    start,
    built,
    pay: await readPay(f, netuid, start, built.layer),
    mode: await epochMode(f, start, netuid),
    mechanisms: toNumber(await effective(f, start, 'MechanismCountCurrent', u16le(netuid))) || 1,
  }
}

const both = (a: Record<string, any[]>, b: Record<string, any[]>, uid: number): SlotValues =>
  Object.fromEntries(
    [...new Set([...Object.keys(a), ...Object.keys(b)])].map((name) => [
      name,
      { before: a[name]?.[uid] ?? null, after: b[name]?.[uid] ?? null },
    ]),
  )

/** percent change; null when there was nothing before */
export const percent = (before: bigint, after: bigint): number | null =>
  before === 0n ? null : Number(((after - before) * 100_000_000n) / before) / 1_000_000

export async function slotReports(
  netuid: number,
  a: Side,
  b: Side,
  floor = MOVED_ALPHA,
): Promise<SlotReport[]> {
  const mechanisms = Math.max(a.mechanisms, b.mechanisms)
  const va = await slotValues(a.f, netuid, a.built.layer, mechanisms)
  const vb = await slotValues(b.f, netuid, b.built.layer, mechanisms)
  const out: SlotReport[] = []
  const none = (uid: number, hotkey: Hex): SlotPay => ({
    uid,
    hotkey,
    miner: [],
    own: 0n,
    root: 0n,
    take: 0n,
    ownersSlot: false,
  })
  for (let uid = 0; uid < Math.max(a.pay.slots.length, b.pay.slots.length); uid++) {
    const x = a.pay.slots[uid] ?? none(uid, b.pay.slots[uid]!.hotkey)
    const y = b.pay.slots[uid] ?? none(uid, x.hotkey)
    // rows are matched by slot number: a change that moved a key to another slot cannot be read as gain or loss
    if (x.hotkey !== y.hotkey)
      throw new NothingToMeasure(
        `slot ${uid} holds another key after the change, so gains and losses cannot be compared slot by slot`,
      )
    const [before, after] = [paidTo(x), paidTo(y)]
    const values = both(va.perSubnet, vb.perSubnet, uid)
    const mech = Array.from({ length: mechanisms }, (_, id) => ({
      id,
      before: x.ownersSlot ? 0 : alpha(x.miner[id] ?? 0n),
      after: y.ownersSlot ? 0 : alpha(y.miner[id] ?? 0n),
      values: both(va.perMechanism[id]!, vb.perMechanism[id]!, uid),
    }))
    const changed = [values, ...mech.map((m) => m.values)].some((v) =>
      Object.values(v).some((x) => x.before !== x.after),
    )
    const held = [minerPart(x), minerPart(y)]
    if (!before && !after && !held[0] && !held[1] && !changed) continue
    const pct = percent(before, after)
    const large = Math.max(alpha(before), alpha(after)) >= floor
    const validator = x.own + x.root + x.take + y.own + y.root + y.take > 0n
    const miner = minerPart(x) + minerPart(y) > 0n
    out.push({
      uid,
      hotkey: x.hotkey,
      role: [
        ...(x.ownersSlot || y.ownersSlot ? (['owner'] as const) : []),
        ...(validator ? (['validator'] as const) : []),
        ...(miner ? (['miner'] as const) : []),
      ],
      before: alpha(before),
      after: alpha(after),
      pct,
      moved: large && before !== after && (pct === null || Math.abs(pct) >= MOVED_PERCENT),
      withheld:
        x.ownersSlot || y.ownersSlot
          ? { before: x.ownersSlot ? alpha(held[0]!) : 0, after: y.ownersSlot ? alpha(held[1]!) : 0 }
          : null,
      parts: {
        miner: { before: x.ownersSlot ? 0 : alpha(held[0]!), after: y.ownersSlot ? 0 : alpha(held[1]!) },
        own: { before: alpha(x.own), after: alpha(y.own) },
        root: { before: alpha(x.root), after: alpha(y.root) },
        take: { before: alpha(x.take), after: alpha(y.take) },
      },
      values,
      mech,
    })
  }
  return out
}

const potsAlpha = (p: Pots): Record<keyof Pots, Alpha> => ({
  miner: alpha(p.miner),
  validator: alpha(p.validator),
  root: alpha(p.root),
  owner: alpha(p.owner),
  gamma: alpha(p.gamma),
})

/** One more block after the epoch, when the pots are empty: what the chain itself puts into each of them. */
export async function fillOfNextBlock(f: Fork, side: Built, netuid: number, more: [Hex, Hex | null][] = []) {
  const layer = side.layer.fork(more)
  const next = await buildBlock(f, { number: side.number, hash: f.hash, layer })
  const [was, is] = [await readPots(f, layer, netuid), await readPots(f, next.layer, netuid)]
  return Object.fromEntries(
    Object.entries(is).map(([k, v]) => [k, v - was[k as keyof Pots]]),
  ) as unknown as Pots
}

export async function subnetName(f: Fork, netuid: number): Promise<string> {
  if (!f.has('SubnetIdentitiesV3')) return ''
  const e = f.entry('SubnetIdentitiesV3')
  const raw = await stored(f.layer, e.key(u16le(netuid)))
  if (!raw) return ''
  const id: any = f.registry.createType(f.registry.createLookupType(e.valueTypeId), hexToU8a(raw))
  return plainText(new TextDecoder().decode(id.subnetName?.toU8a?.(true) ?? new Uint8Array()))
}

/** the hash a release's manifest names, so that anybody can check which binary ran */
export async function codeHash(f: Fork): Promise<string> {
  const code = hexToU8a(
    (await stored(f.base.storage as any, RUNTIME_CODE)) ?? (await f.store.get(RUNTIME_CODE)),
  )
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', code as Uint8Array<ArrayBuffer>))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export interface Pair {
  e: EpochFork
  a: Side
  b: Side
  branches: Branches
  control: Checked
  split?: SplitApplied | undefined
  fill?: { control: Pots; changed: Pots } | undefined
  /** tempo mode: the pot may hold a part of a tempo only, and what counts as moved shrinks with it */
  partly?: boolean
}

/** The part of a report that is the same for a change and for an upgrade. */
export async function baseReport({ e, a, b, branches, control, split, fill, partly = false }: Pair) {
  const { f, netuid, real } = e
  const sub = u16le(netuid)
  const epochBlock = a.built.number
  const before = await readPots(f, a.start, netuid)
  const after = await readPots(f, b.start, netuid)
  const lastEpochBlock = toNumber(await stored(a.start, f.entry('LastEpochBlock').key(sub)))
  const tempo = toNumber(await effective(f, a.start, 'Tempo', sub))
  const blocks = epochBlock - lastEpochBlock
  const perBlock = async (s: Side) =>
    toBig(await stored(s.built.layer, s.f.entry('SubnetAlphaOutEmission').key(sub)))
  /** the pot plus what the epoch's own block added to it before paying it out */
  const full = async (pot: bigint, share: bigint, s: Side) => pot + ((await perBlock(s)) * share) / ONE
  // the pots hold every block since the last epoch; the epoch's own block joins them only while they are paid out
  const total = (await perBlock(a)) * BigInt(blocks - 1)
  const inPots = Object.values(before).reduce((x, y) => x + y, 0n) - before.gamma
  const shares = f.has('SubnetEmissionWeights')
    ? await Promise.all([a, b].map(async (s) => (await readSplit(s.f, s.start, netuid)).split))
    : null
  const owner = shares
    ? {
        before: alpha(await full(before.owner, shares[0]!.owner, a)),
        after: alpha(await full(after.owner, shares[1]!.owner, b)),
      }
    : { before: alpha(before.owner), after: alpha(after.owner) }
  const sides = (pick: (p: Pay) => bigint) => ({ before: alpha(pick(a.pay)), after: alpha(pick(b.pay)) })
  const slots = await slotReports(
    netuid,
    a,
    b,
    partly && blocks < tempo ? (MOVED_ALPHA * blocks) / tempo : MOVED_ALPHA,
  )
  const { comparison: _, alone: __, ...check } = control
  return {
    version: 1 as const,
    notForecast: `Epoch ${real.number}, which already happened. Not a forecast of the next one.`,
    netuid,
    subnetName: await subnetName(f, netuid),
    epochBlock,
    blockHash: real.hash,
    mode: 'rewind' as 'rewind' | 'tempo',
    epochMode: { control: a.mode, changed: b.mode },
    pot: {
      blocks,
      of: tempo,
      dividedAgain: split !== undefined,
      control: potsAlpha(before),
      changed: potsAlpha(after),
      ...(split && {
        split: Object.fromEntries(
          SPLIT_PARTS.map((p) => [p, { before: percentOf(split.old[p]), after: percentOf(split.next[p]) }]),
        ),
      }),
    },
    fill: fill ? { control: potsAlpha(fill.control), changed: potsAlpha(fill.changed) } : null,
    edits: branches.edits,
    control: check,
    slots,
    slotCount: Math.max(a.pay.slots.length, b.pay.slots.length),
    totals: {
      miners: sides((p) => p.miners),
      withheld: sides((p) => p.withheld),
      validatorsOwn: sides((p) => p.own),
      root: sides((p) => p.root),
      take: sides((p) => p.take),
      outside: sides((p) => p.outside),
      validators: sides(validatorsTotal),
      owner,
      neverPaidPercent: total > 0n ? Number(((total - inPots) * 1_000_000n) / total) / 10_000 : null,
    },
  }
}

/** 18% is stored as 17.99999%: shares closer than a millionth are the same share */
export const sameSplit = ({ old, next }: SplitApplied): boolean =>
  SPLIT_PARTS.every((p) => (old[p] > next[p] ? old[p] - next[p] : next[p] - old[p]) < ONE / 1_000_000n)

export interface WhatIfOptions {
  netuid: number
  change: Change
  /** the block of a past epoch; without it, the newest finished one */
  block?: number
  guard?: Guard
  cache?: Cache
  onStep?: Steps
  /** the unchanged side compared with mainnet, told before the changed side has run */
  onChecked?: (control: ControlCheck) => void
  /** in words, where the newest block comes from when it is not the node: "As of 23 December, ..." */
  asOf?: string
  /** false: do not ask when the owner could send it (needs the newest block) */
  send?: boolean
}

/** When mainnet would take the call. An answer that does not come is not a reason to fail. */
export const whenToSend = (
  guard: Guard,
  f: Fork,
  netuid: number,
  change: Change,
  head: number,
): Promise<Send | null> =>
  sendableFrom(guard, f, netuid, change).catch(
    (err): Send => ({
      status: 'unconfirmed',
      source: 'node',
      head,
      fromBlock: null,
      wait: null,
      text: `We could not confirm when you may send this: ${plainText(String(err.message), 160)}`,
    }),
  )

/** Fork, change one thing, run the epoch twice, read who gains and who loses, and check the unchanged side. */
export async function whatIf(o: WhatIfOptions): Promise<Report> {
  const started = Date.now()
  const { netuid, change, guard = new Guard(), cache, onStep } = o
  const last = await lastEpoch(guard, netuid, o.block)
  if (o.block !== undefined && last.block !== o.block)
    throw new NoEpoch(
      `subnet ${netuid} had no epoch in block ${o.block}; the one before it ran in ${last.block}`,
    )
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep)
  const { f } = e
  // asked at the newest block while the epoch runs
  const sending = o.send === false ? Promise.resolve(null) : whenToSend(guard, f, netuid, change, last.head)
  try {
    const branches = new Branches(f)
    const split = await applyChange(branches, netuid, change)
    onStep?.(`the change waits on a second copy: ${change.text}`)
    const a = await runEpoch(e, f, branches.control)
    onStep?.(`ran the epoch of block ${last.block} unchanged`)
    const control = await checkControl(e, branches.control, a.built, onStep)
    onStep?.(`unchanged side: ${control.equal} of ${control.entries} values equal mainnet's`)
    o.onChecked?.(control)
    const b = await runEpoch(e, f, branches.changed)
    onStep?.('ran it again with the change')
    let fill: Pair['fill']
    if (split) {
      await loadNextBlock(f, { layer: a.built.layer, block: last.block })
      fill = {
        control: await fillOfNextBlock(f, a.built, netuid),
        changed: await fillOfNextBlock(f, a.built, netuid, split.wrote),
      }
      const off = fillDistance(fill.control, fill.changed, split.old, split.next)
      if (off > FILL_TOLERANCE)
        throw new NothingToMeasure(
          `the chain's own next block does not divide its output the way we divided the pots (${off} rao off), so the answer cannot be trusted`,
        )
      onStep?.('the chain divides its next block in the same proportions')
    }
    const asked = await sending
    const send =
      asked && o.asOf ? { ...asked, source: 'snapshot' as const, text: `${o.asOf} ${asked.text}` } : asked
    const moves = change.kind === 'setting' ? change.setting.moves : 'miners and validators'
    const report: Report = {
      ...(await baseReport({ e, a, b, branches, control, split, fill })),
      kind: 'change',
      runtime: { spec: f.spec, sha256: await codeHash(f), source: 'chain', migrations: 'none' },
      change: {
        kind: change.kind,
        text: change.text,
        moves,
        sender: change.kind === 'setting' ? change.setting.sender : change.kind === 'split' ? 'owner' : null,
        inForce:
          change.kind === 'split'
            ? sameSplit(split!)
            : change.kind === 'setting' && changesNothing(f, branches.wrote),
        wrote: branches.wrote,
        realCase: realCases(change),
      },
      send,
      next: '',
      timing: {
        seconds: (Date.now() - started) / 1000,
        requests: guard.requests,
        throttled: guard.throttled,
      },
    }
    return { ...report, next: nextStep(report) }
  } finally {
    await cache
      ?.save(f.store)
      .catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`))
  }
}
