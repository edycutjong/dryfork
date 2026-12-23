import { u8aToHex } from '@polkadot/util'
import type { OwnerCall } from './apply.ts'
import { ownerOf, settingCall, splitCall } from './apply.ts'
import { applyCall } from './calls.ts'
import type { Change } from './change.ts'
import type { Fork } from './engine.ts'
import { effective, openFork, stored } from './engine.ts'
import { finalizedHead } from './epochs.ts'
import type { Guard } from './guard.ts'
import { toBig, toNumber, u16le, u32le, u64le } from './keys.ts'
import type { Layer } from './layer.ts'
import { loadForCall, loadNextBlock } from './loader.ts'
import { newSplit, readSplit } from './pots.ts'
import type { Hex } from './store.ts'

/** When mainnet would accept the owner's call. It is one try: the wait after it is long. */
export interface Send {
  /** where the newest block was read; a snapshot's is as old as the snapshot */
  source: 'node' | 'snapshot'
  status: 'now' | 'later' | 'refused' | 'unconfirmed'
  /** the finalized block these numbers were read at */
  head: number
  fromBlock: number | null
  /** blocks after `fromBlock` in which the same setting cannot be sent again */
  wait: number | null
  text: string
}

/** the split between mechanisms waits this long; the number stands in the chain's code, not in its storage */
const MECHANISM_WAIT = 7200
const FAR = 100_000

/**
 * Read the chain's own timers at the finalized head, work out the first block for the call and for the one after it, and
 * then ask the runtime: the call must pass at those blocks and fail one block earlier. Without that answer no
 * number is given.
 */
export async function sendableFrom(
  guard: Guard,
  sibling: Fork,
  netuid: number,
  change: Change,
  at?: number,
): Promise<Send | null> {
  if (change.kind !== 'split' && change.kind !== 'setting') return null
  if (change.kind === 'setting' && change.setting.sender === 'root') return null
  const head = at ?? (await finalizedHead(guard)).number
  const f = await openFork({ block: head, guard, sibling })
  // a new consensus mode works out the validators again, and for that the call reads what an epoch reads
  if (change.kind === 'setting' && change.setting.name === 'epoch_consensus')
    await loadNextBlock(f, { netuids: [netuid] })
  else await loadForCall(f, netuid)
  const from = await ownerOf(f, f.layer, netuid)
  let owner: OwnerCall
  if (change.kind === 'setting') owner = await settingCall(f, f.layer, netuid, change.setting, change.value)
  else {
    const { split, gamma } = await readSplit(f, f.layer, netuid)
    owner = await splitCall(f, f.layer, netuid, newSplit(split, gamma, change.parts))
  }
  return tryBlocks(f, netuid, head, { ...owner, from })
}

export interface Schedule {
  tempo: number
  lastEpoch: number
  freeze: number
}
/** the subnet's last epoch at block b, if epochs keep their schedule */
export const epochBefore = (s: Schedule, b: number): number =>
  b < s.lastEpoch ? s.lastEpoch : s.lastEpoch + Math.floor((b - s.lastEpoch) / s.tempo) * s.tempo
export const frozen = (s: Schedule, b: number): boolean =>
  s.tempo > 0 && epochBefore(s, b) + s.tempo - b < s.freeze
/** first block from b on that lies outside the freeze window */
export const firstOpen = (s: Schedule, b: number): number | null => {
  for (let i = b; i < b + 2 * s.tempo + 1; i++) if (!frozen(s, i)) return i
  return null
}

export async function tryBlocks(f: Fork, netuid: number, head: number, owner: OwnerCall): Promise<Send> {
  const sub = u16le(netuid)
  const num = async (name: string, ...parts: Uint8Array[]) =>
    toNumber(await effective(f, f.layer, name, ...parts))
  const schedule: Schedule = {
    tempo: await num('Tempo', sub),
    lastEpoch: await num('LastEpochBlock', sub),
    freeze: await num('AdminFreezeWindow'),
  }
  const wait =
    owner.wait === 'split'
      ? await num('SubnetEmissionWeightsRateLimit')
      : owner.wait === 'mechanisms'
        ? MECHANISM_WAIT
        : schedule.tempo * (await num('OwnerHyperparamRateLimit'))
  const last = Number(toBig(await stored(f.layer, owner.timer!)))
  const unconfirmed: Send = {
    source: 'node',
    status: 'unconfirmed',
    head,
    fromBlock: null,
    wait: null,
    text: 'We could not confirm when mainnet would accept this call.',
  }
  const first = firstOpen(schedule, Math.max(head + 1, last ? last + wait : 0))
  const second = first === null ? null : firstOpen(schedule, first + wait)
  if (first === null || second === null || first - head > FAR) return unconfirmed

  const at = (b: number, more: [Hex, Hex | null][] = []): Layer =>
    f.layer.fork([
      [f.entry('LastEpochBlock').key(sub), u8aToHex(u64le(epochBefore(schedule, b)))],
      [f.entry('BlocksSinceLastStep').key(sub), u8aToHex(u64le(b - epochBefore(schedule, b)))],
      [f.entry('PendingEpochAt').key(sub), null],
      [f.entry('System.Number').key(), u8aToHex(u32le(b))],
      ...more,
    ])
  const answer = async (b: number, more?: [Hex, Hex | null][]) =>
    (await applyCall(f, at(b, more), { from: owner.from, call: owner.call })).error
  const sent: [Hex, Hex | null][] = [[owner.timer!, u8aToHex(u64le(first))]]
  const accepted = await answer(first)
  if (accepted !== null) {
    return {
      source: 'node',
      status: 'refused',
      head,
      fromBlock: null,
      wait: null,
      text: `Mainnet would refuse this call in block ${first}: ${accepted}.`,
    }
  }
  const early = first > head + 1 ? await answer(first - 1) : 'not asked'
  const tooSoon = await answer(second - 1, sent)
  const again = await answer(second, sent)
  if (early === null || tooSoon === null || again !== null) return unconfirmed
  const now = first === head + 1
  const start = now
    ? `You can send this now (read at block ${head}).`
    : `You can send this from block ${first}, in ${first - head} blocks (read at block ${head}).`
  return {
    source: 'node',
    status: now ? 'now' : 'later',
    head,
    fromBlock: first,
    wait: second - first,
    text: `${start} It is one try: after that, not again for ${second - first} blocks, if epochs keep their schedule.`,
  }
}
