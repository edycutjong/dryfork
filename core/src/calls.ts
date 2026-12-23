import { hexToU8a } from '@polkadot/util'
import type { Fork } from './engine.ts'
import { blockOn, stored } from './engine.ts'
import type { Diff, Layer } from './layer.ts'
import type { Hex } from './store.ts'
import { MAP_LENGTH } from './store.ts'

export interface Edit {
  /** in words, for the box "Edits we made" */
  label: string
  /** storage name, for example "SubtensorModule.PendingServerEmission" */
  name: string
  key: Hex
  before: Hex | null
  after: Hex | null
  /** which of the two blocks got it; a lifted timer counts for one call only and is in neither */
  branch: 'both' | 'changed' | 'one call'
}

export const storageName = (f: Fork, key: Hex): string =>
  f.byPrefix.get(key.slice(0, MAP_LENGTH))?.full ?? key

/** A write that comes from us and not from the chain, with the value it replaces. */
export async function editOf(
  f: Fork,
  layer: Layer,
  label: string,
  key: Hex,
  after: Hex | null,
  branch: Edit['branch'],
): Promise<Edit> {
  return { label, name: storageName(f, key), key, before: await stored(layer, key), after, branch }
}

export interface CallResult {
  /** the chain's error name; null when the call went through */
  error: string | null
  /** what the call wrote, without the block's own bookkeeping */
  wrote: [Hex, Hex | null][]
}

const EXTRINSIC_INDEX = '0x3a65787472696e7369635f696e646578'
/** a signature no real key can make; only the fork's engine accepts it */
const PLACEHOLDER = new Uint8Array(64).fill(0xcd)
PLACEHOLDER.set([0xde, 0xad, 0xbe, 0xef])

/** why the chain said no, as "pallet.Error"; null when it said yes */
export function refusal(f: Fork, result: Hex): string | null {
  const r: any = f.registry.createType('ApplyExtrinsicResult', result)
  if (r.isErr) return `invalid transaction: ${JSON.stringify(r.asErr.toHuman())}`
  if (r.asOk.isOk) return null
  const e = r.asOk.asErr
  if (!e.isModule) return e.toString()
  const { section, name } = f.registry.findMetaError(e.asModule)
  return `${section}.${name}`
}

/** a call sent by root succeeds even when the call inside it failed: that answer is in an event */
function sudoRefusal(f: Fork, diff: [Hex, Hex | null][]): string | null {
  const raw = diff.find(([k]) => k === f.entry('System.Events').key())?.[1]
  if (!raw) return null
  for (const { event } of f.registry.createType('Vec<EventRecord>', hexToU8a(raw)) as any) {
    if (event.section !== 'sudo' || event.method !== 'Sudid' || !event.data[0].isErr) continue
    const e = event.data[0].asErr
    if (!e.isModule) return e.toString()
    const { section, name } = f.registry.findMetaError(e.asModule)
    return `${section}.${name}`
  }
  return null
}

/** Encode a call from any address with a placeholder signature. No key is involved. */
export async function impersonate(f: Fork, layer: Layer, from: Hex, call: any): Promise<Hex> {
  const account = await stored(layer, f.entry('System.Account').key(hexToU8a(from)))
  const nonce = account ? f.registry.createType('AccountInfo', hexToU8a(account)).nonce : 0
  const tx: any = f.registry.createType('GenericExtrinsic', call)
  tx.signFake(from, {
    blockHash: f.hash,
    genesisHash: f.hash,
    runtimeVersion: await f.base.runtimeVersion,
    nonce,
  })
  tx.signature.set(PLACEHOLDER)
  return tx.toHex()
}

/**
 * Run one call from any address, as if it were the last transaction of the fork's block: no new block starts,
 * so the epoch still lies ahead. `lift` replaces entries during this call only.
 */
export async function applyCall(
  f: Fork,
  layer: Layer,
  { from, call, lift = [] }: { from: Hex; call: any; lift?: Diff },
): Promise<CallResult> {
  const during = layer.fork(lift)
  const tx = await impersonate(f, during, from, call)
  const r = await blockOn(f, during).call('BlockBuilder_apply_extrinsic', [tx as `0x${string}`])
  const error = refusal(f, r.result) ?? sudoRefusal(f, r.storageDiff as [Hex, Hex | null][])
  const system = f.entry('System.Number').prefix.slice(0, 34)
  const accounts = f.entry('System.Account').prefix
  const wrote = (r.storageDiff as [Hex, Hex | null][]).filter(
    ([k]) => k !== EXTRINSIC_INDEX && (!k.startsWith(system) || k.startsWith(accounts)),
  )
  return { error, wrote: error ? [] : wrote.map(([k, v]) => [k, v ?? null]) }
}
