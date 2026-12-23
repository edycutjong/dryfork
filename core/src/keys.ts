import type { TypeRegistry } from '@polkadot/types'
import { compactStripLength, hexToU8a, stringToU8a, u8aConcat, u8aToHex } from '@polkadot/util'
import { blake2AsU8a, xxhashAsU8a } from '@polkadot/util-crypto'
import type { Hex } from './store.ts'

export const RUNTIME_CODE = '0x3a636f6465'

const HASHERS: Record<string, (b: Uint8Array) => Uint8Array> = {
  Identity: (b) => b,
  Twox64Concat: (b) => u8aConcat(xxhashAsU8a(b, 64), b),
  Twox128: (b) => xxhashAsU8a(b, 128),
  Twox256: (b) => xxhashAsU8a(b, 256),
  Blake2_128: (b) => blake2AsU8a(b, 128),
  Blake2_128Concat: (b) => u8aConcat(blake2AsU8a(b, 128), b),
  Blake2_256: (b) => blake2AsU8a(b, 256),
}

export const u16le = (n: number): Uint8Array => new Uint8Array([n & 255, n >> 8])
export const u32le = (n: number): Uint8Array => {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n, true)
  return b
}
export const u64le = (n: number | bigint): Uint8Array => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true)
  return b
}
/** little-endian number behind a stored value; an absent value counts as 0, as it does in the runtime */
export const toNumber = (h: Hex | null | undefined): number => {
  if (!h || h.length <= 2) return 0
  return Number(BigInt(`0x${h.slice(2).match(/../g)!.reverse().join('')}`))
}
/** SCALE compact number at an offset: [offset after it, value] */
export const compactAt = (u: Uint8Array, o: number): [number, number] => {
  const b = (i: number) => u[o + i] ?? 0
  const mode = b(0) & 3
  if (mode === 0) return [o + 1, b(0) >> 2]
  if (mode === 1) return [o + 2, (b(0) | (b(1) << 8)) >> 2]
  if (mode === 2) return [o + 4, (b(0) | (b(1) << 8) | (b(2) << 16) | (b(3) * 2 ** 24)) >>> 2]
  throw new Error('compact number too large')
}
const stored = (raw: Hex | null | undefined) => {
  const u = hexToU8a(raw ?? '0x00')
  const [start, count] = compactAt(u, 0)
  return { view: new DataView(u.buffer, u.byteOffset, u.length), start, count }
}
const listOf =
  <T>(size: number, read: (view: DataView, at: number) => T) =>
  (raw: Hex | null | undefined): T[] => {
    const { view, start, count } = stored(raw)
    return Array.from({ length: count }, (_, i) => read(view, start + size * i))
  }
/** stored lists: one number per slot in most of them */
export const u16List = listOf(2, (v, at) => v.getUint16(at, true))
export const u64List = listOf(8, (v, at) => v.getBigUint64(at, true))
export const boolList = listOf(1, (v, at) => v.getUint8(at) === 1)
/** little-endian amount behind a stored value, without rounding; an absent value counts as 0 */
export const toBig = (h: Hex | null | undefined): bigint =>
  !h || h.length <= 2 ? 0n : BigInt(`0x${h.slice(2).match(/../g)!.reverse().join('')}`)
/** SCALE compact number, as it stands in front of a list */
export const compactOf = (n: number): Uint8Array =>
  n < 64
    ? new Uint8Array([n << 2])
    : n < 16_384
      ? new Uint8Array([((n << 2) | 1) & 255, n >> 6])
      : u32le(n * 4 + 2)

/** bytes stored with a length in front, without it */
export const stripLength = (u: Uint8Array): Hex => u8aToHex(compactStripLength(u)[1])

/** On chain, weights and bonds of mechanism m of subnet n live under the index n + 4096 * m. */
export const MECHANISM_STEP = 4096
export const mechanismIndexes = (netuid: number, mechanisms: number): number[] =>
  Array.from({ length: Math.max(1, mechanisms) }, (_, m) => netuid + MECHANISM_STEP * m)

/** What one part of a storage key means. `net` is a subnet, `mech` a subnet plus mechanism, `mid` a mechanism. */
export type Part = 'net' | 'mech' | 'mid' | 'acct' | (string & {})

export interface Entry {
  /** "SubtensorModule.Weights" */
  full: string
  pallet: string
  name: string
  parts: Part[]
  prefix: Hex
  keyTypeId: any
  valueTypeId: any
  /** what the runtime reads when nothing is stored; null when it reads "nothing" */
  fallback: Hex | null
  /** full key from its encoded parts */
  key(...parts: Uint8Array[]): Hex
  /** beginning of the keys that share these first parts */
  under(...parts: Uint8Array[]): Hex
}

export type Entries = Map<string, Entry>

export const mapPrefix = (pallet: string, name: string): Uint8Array =>
  u8aConcat(xxhashAsU8a(stringToU8a(pallet), 128), xxhashAsU8a(stringToU8a(name), 128))

export function makeEntry(
  pallet: string,
  name: string,
  parts: Part[],
  hashers: string[],
  { keyTypeId = null, valueTypeId = null, fallback = null }: Partial<Entry> = {},
): Entry {
  const base = mapPrefix(pallet, name)
  const under = (...values: Uint8Array[]) =>
    u8aToHex(u8aConcat(base, ...values.map((v, i) => HASHERS[hashers[i]!]!(v))))
  return {
    full: `${pallet}.${name}`,
    pallet,
    name,
    parts,
    prefix: u8aToHex(base),
    keyTypeId,
    valueTypeId,
    fallback,
    under,
    key: (...values) => {
      if (values.length !== parts.length) throw new Error(`${pallet}.${name} takes ${parts.length} key parts`)
      return under(...values)
    },
  }
}

/**
 * Every storage entry of the runtime, with the meaning of its key parts read from the runtime's own metadata.
 * The loader asks for "all maps keyed by subnet and account" instead of naming them, so a map added by a
 * runtime upgrade is loaded too.
 */
export function readEntries(registry: TypeRegistry): Entries {
  const meaning = (id: any): Part => {
    const def = registry.lookup.getTypeDef(id)
    const label = `${def.lookupName ?? ''} ${registry.lookup.getSiType(id).path.map(String).join('::')}`
    if (/NetUidStorageIndex/.test(label)) return 'mech'
    if (/NetUid/.test(label)) return 'net'
    if (/MechId/.test(label)) return 'mid'
    if (/AccountId32/.test(def.type + label)) return 'acct'
    return def.type
  }
  const out: Entries = new Map()
  for (const pallet of (registry.metadata as any).pallets) {
    if (pallet.storage.isNone) continue
    const storage = pallet.storage.unwrap()
    for (const item of storage.items) {
      let parts: Part[] = []
      let hashers: string[] = []
      let id = null
      if (item.type.isMap) {
        const map = item.type.asMap
        id = map.key
        hashers = map.hashers.map((h: any) => h.type)
        parts = hashers.length > 1 ? registry.lookup.getSiType(id).def.asTuple.map(meaning) : [meaning(id)]
      }
      const e = makeEntry(storage.prefix.toString(), item.name.toString(), parts, hashers, {
        keyTypeId: id,
        valueTypeId: item.type.isMap ? item.type.asMap.value : item.type.asPlain,
        fallback: item.modifier.isOptional ? null : item.fallback.toHex(),
      })
      out.set(e.full, e)
    }
  }
  return out
}
