import { hexToU8a } from '@polkadot/util'
import { SETTINGS, SPLIT_PARTS } from './change.ts'
import { effective, stored } from './engine.ts'
import { NothingToMeasure } from './errors.ts'
import { boolList, toNumber, u16List, u16le } from './keys.ts'
import { epochMode } from './pay.ts'
import { percentOf, readSplit } from './pots.ts'
import type { EpochFork } from './prove.ts'
import { subnetName } from './whatif.ts'

/** What a change picker shows about a subnet before anything is changed. All of it is read from the fork. */
export interface SubnetFacts {
  netuid: number
  /** written by the subnet's owner; untrusted text */
  name: string
  epochBlock: number
  spec: number
  slots: number
  mechanisms: number
  epochMode: 'yuma' | 'null'
  /** percent of the subnet's output per part; null on runtimes without a split */
  split: Record<(typeof SPLIT_PARTS)[number], number> | null
  settings: {
    name: string
    value: string | null
    accepts: string
    moves: string
    sender: 'owner' | 'root'
  }[]
  /** validators that count, most stake first */
  validators: { uid: number; stakePercent: number }[]
}

const decode = (f: EpochFork['f'], name: string, raw: string): string => {
  const e = f.entry(name)
  const v: any = f.registry.createType(f.registry.createLookupType(e.valueTypeId), hexToU8a(raw))
  const json = v.toJSON()
  if (Array.isArray(json)) return json.join(',')
  if (typeof json === 'boolean') return json ? 'on' : 'off'
  if (name === 'SubnetEpochConsensus') return v.toString().toLowerCase()
  return String(json)
}

export async function subnetFacts({ f, netuid, real }: EpochFork): Promise<SubnetFacts> {
  const sub = u16le(netuid)
  const at = async (name: string) => (await stored(f.layer, f.entry(name).key(sub))) as string | null
  const slots = toNumber(await effective(f, f.layer, 'SubnetworkN', sub))
  const mechanisms = toNumber(await effective(f, f.layer, 'MechanismCountCurrent', sub)) || 1

  const stake = u16List((await at('StakeWeight')) as any)
  const permits = boolList((await at('ValidatorPermit')) as any)
  const active = boolList((await at('Active')) as any)
  const counts = stake
    .map((s, uid) => ({ uid, s: permits[uid] && active[uid] ? s : 0 }))
    .filter((v) => v.s > 0)
  const total = counts.reduce((n, v) => n + v.s, 0)

  let split: SubnetFacts['split'] = null
  try {
    const { split: s } = await readSplit(f, f.layer, netuid)
    split = Object.fromEntries(SPLIT_PARTS.map((p) => [p, Number(percentOf(s[p]).toFixed(2))])) as any
  } catch (e) {
    if (!(e instanceof NothingToMeasure)) throw e
  }

  const settings: SubnetFacts['settings'] = []
  for (const s of SETTINGS) {
    let value: string | null = null
    if (f.has(s.entry)) {
      const raw = await effective(f, f.layer, s.entry, sub)
      value = raw ? decode(f, s.entry, raw) : null
    }
    settings.push({ name: s.name, value, accepts: s.accepts, moves: s.moves, sender: s.sender })
  }

  return {
    netuid,
    name: await subnetName(f, netuid),
    epochBlock: real.number,
    spec: f.spec,
    slots,
    mechanisms,
    epochMode: await epochMode(f, f.layer, netuid),
    split,
    settings,
    validators: counts
      .sort((a, b) => b.s - a.s)
      .slice(0, 8)
      .map((v) => ({ uid: v.uid, stakePercent: Number(((v.s / total) * 100).toFixed(1)) })),
  }
}
