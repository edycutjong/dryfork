import { hexToU8a } from '@polkadot/util'
import type { Fork } from './engine.ts'
import { effective, stored } from './engine.ts'
import { MECHANISM_STEP, toBig, toNumber, u16le } from './keys.ts'
import type { Layer } from './layer.ts'
import { ONE, readPots, readSplit } from './pots.ts'
import type { Hex } from './store.ts'

export interface SlotPay {
  uid: number
  hotkey: Hex
  /** what the chain paid this slot as a miner, one amount per mechanism */
  miner: bigint[]
  /** dividends from the subnet's own stake, from root stake, and the validator's take of both */
  own: bigint
  root: bigint
  take: bigint
  /** the slot belongs to the subnet's owner, so the chain burns or recycles its miner part */
  ownersSlot: boolean
}

export interface Pay {
  slots: SlotPay[]
  /** paid to miners, and aimed at the owner's own slots and held back */
  miners: bigint
  withheld: bigint
  own: bigint
  root: bigint
  take: bigint
  /** dividends of hotkeys that have no slot here, take included */
  outside: bigint
}

const PER_U16 = 65_535n

/**
 * The chain stores dividends after the validator's take, with take = floor(rate * total). This is the smallest
 * total that leaves `net`, so a rebuilt amount can be one rao too small.
 */
export function takeOf(net: bigint, rate: bigint): bigint {
  if (net === 0n || rate === 0n) return 0n
  if (rate >= PER_U16) return 0n
  let total = (net * PER_U16) / (PER_U16 - rate)
  while (total - (total * rate) / PER_U16 < net) total++
  while (total > net && total - 1n - ((total - 1n) * rate) / PER_U16 >= net) total--
  return total - net
}

const sum = (list: bigint[]) => list.reduce((a, b) => a + b, 0n)
export const minerPart = (s: SlotPay): bigint => sum(s.miner)
/** what a slot is paid; the held-back part never reaches anybody and does not count */
export const paidTo = (s: SlotPay): bigint => (s.ownersSlot ? 0n : minerPart(s)) + s.own + s.root + s.take

/**
 * What the chain paid in this epoch, from what it paid out: the miners' event and the two dividend maps. The stored
 * `Emission` is not that amount on a subnet with its own split. `before` is the state before the block: the
 * takes in force are read there.
 */
export async function readPay(f: Fork, netuid: number, before: Layer, after: Layer): Promise<Pay> {
  const sub = u16le(netuid)
  const count = toNumber(await stored(after, f.entry('SubnetworkN').key(sub)))
  const mechanisms = toNumber(await effective(f, before, 'MechanismCountCurrent', sub)) || 1
  const hotkeys = await Promise.all(
    Array.from({ length: count }, (_, uid) => stored(after, f.entry('Keys').key(sub, u16le(uid)))),
  )
  const owner = await stored(after, f.entry('SubnetOwner').key(sub))
  const ownerHotkey = await stored(after, f.entry('SubnetOwnerHotkey').key(sub))
  const slots = await Promise.all(
    hotkeys.map(async (h, uid): Promise<SlotPay> => {
      const hotkey = h ?? '0x'
      const cold = h && (await stored(after, f.entry('Owner').key(hexToU8a(h))))
      return {
        uid,
        hotkey,
        miner: Array.from({ length: mechanisms }, () => 0n),
        own: 0n,
        root: 0n,
        take: 0n,
        ownersSlot: h !== null && (h === ownerHotkey || (owner !== null && cold === owner)),
      }
    }),
  )
  const events = await stored(after, f.entry('System.Events').key())
  for (const { event } of f.registry.createType('Vec<EventRecord>', hexToU8a(events ?? '0x00')) as any) {
    if (event.section !== 'subtensorModule' || event.method !== 'IncentiveAlphaEmittedToMiners') continue
    const index = Number(event.data[0])
    if (index % MECHANISM_STEP !== netuid) continue
    const mechanism = Math.floor(index / MECHANISM_STEP)
    event.data[1].forEach((v: any, uid: number) => {
      const slot = slots[uid]
      if (slot) slot.miner[mechanism] = (slot.miner[mechanism] ?? 0n) + BigInt(v.toString())
    })
  }
  const bySlot = new Map(slots.map((s) => [s.hotkey, s]))
  let outside = 0n
  for (const [name, part] of [
    ['AlphaDividendsPerSubnet', 'own'],
    ['RootAlphaDividendsPerSubnet', 'root'],
  ] as const) {
    const prefix = f.entry(name).under(sub)
    let cursor = prefix
    for (;;) {
      const page = await after.getKeysPaged(prefix, 256, cursor)
      for (const key of page) {
        const hotkey = `0x${key.slice(-64)}`
        const net = toBig(await stored(after, key))
        if (net === 0n) continue
        const rate = toBig(await effective(f, before, 'Delegates', hexToU8a(hotkey)))
        const take = takeOf(net, rate)
        const slot = bySlot.get(hotkey)
        if (slot) {
          slot[part] += net
          slot.take += take
        } else outside += net + take
      }
      if (page.length < 256) break
      cursor = page.at(-1)!
    }
  }
  return {
    slots,
    miners: sum(slots.filter((s) => !s.ownersSlot).map(minerPart)),
    withheld: sum(slots.filter((s) => s.ownersSlot).map(minerPart)),
    own: sum(slots.map((s) => s.own)),
    root: sum(slots.map((s) => s.root)),
    take: sum(slots.map((s) => s.take)),
    outside,
  }
}

export const validatorsTotal = (p: Pay): bigint => p.own + p.root + p.take + p.outside
export const alpha = (rao: bigint): number => Number(rao) / 1e9
export const totalPaid = (p: Pay): number => alpha(p.miners + p.withheld + validatorsTotal(p))

/** `null` is the chain's simpler mode, in which one validator decides */
export async function epochMode(f: Fork, layer: Layer, netuid: number): Promise<'yuma' | 'null'> {
  if (!f.has('SubnetEpochConsensus')) return 'yuma'
  return toNumber(await effective(f, layer, 'SubnetEpochConsensus', u16le(netuid))) === 1 ? 'null' : 'yuma'
}

/**
 * How far the parts of the pay are from the pots they came from, in alpha: the pot before the block plus what the block
 * itself adds to it. Null for runtimes from before subnets had a split of their own.
 */
export async function sumsOff(f: Fork, netuid: number, before: Layer, after: Layer, pay: Pay) {
  if (!f.has('SubnetEmissionWeights')) return null
  const pots = await readPots(f, before, netuid)
  const { split } = await readSplit(f, before, netuid)
  const out = toBig(await stored(after, f.entry('SubnetAlphaOutEmission').key(u16le(netuid))))
  const miners = pots.miner + (out * split.miner) / ONE
  const validators = pots.validator + pots.root + (out * split.validator) / ONE
  return {
    miners: alpha(pay.miners + pay.withheld - miners),
    validators: alpha(validatorsTotal(pay) - validators),
  }
}
