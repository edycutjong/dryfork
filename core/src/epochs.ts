import { u8aToHex } from '@polkadot/util'
import { Usage } from './errors.ts'
import type { Guard } from './guard.ts'
import { NoBlock } from './guard.ts'
import { mapPrefix, toNumber, u16le } from './keys.ts'
import type { Hex } from './store.ts'

const key = (name: string, netuid?: number): Hex =>
  u8aToHex(mapPrefix('SubtensorModule', name)) +
  (netuid === undefined ? '' : u8aToHex(u16le(netuid)).slice(2))

/** read a few keys at one block; also used before any runtime is loaded */
export async function readAt(guard: Guard, hash: Hex, keys: Hex[]): Promise<Map<Hex, Hex | null>> {
  const r = await guard.send('state_queryStorageAt', [keys, hash])
  return new Map(r[0]?.changes ?? [])
}

/** The newest block that can no longer be taken back. A reorganisation must not look like a mismatch. */
export async function finalizedHead(guard: Guard): Promise<{ number: number; hash: Hex }> {
  const hash: Hex = await guard.send('chain_getFinalizedHead', [])
  const header = await guard.send('chain_getHeader', [hash])
  return { number: Number(header.number), hash }
}

async function subnets(guard: Guard, hash: Hex): Promise<number[]> {
  const prefix = key('NetworksAdded')
  const keys: Hex[] = await guard.send('state_getKeysPaged', [prefix, 1000, prefix, hash])
  return keys.map((k) => toNumber(`0x${k.slice(-4)}`)).sort((a, b) => a - b)
}

/**
 * The block of the subnet's newest finished epoch at or before `at` (default: the finalized head). The chain writes it
 * down when the epoch has really run, so one that was put off or skipped is not taken for it.
 */
export async function lastEpoch(
  guard: Guard,
  netuid: number,
  at?: number,
): Promise<{ block: number; head: number }> {
  const finalized = at === undefined ? await finalizedHead(guard) : undefined
  const head = finalized?.number ?? at!
  const hash = finalized?.hash ?? (await guard.send('chain_getBlockHash', [head]))
  if (!hash) throw new NoBlock(`block ${head} does not exist yet`)
  const [exists, ran] = [key('NetworksAdded', netuid), key('LastMechansimStepBlock', netuid)]
  const got = await readAt(guard, hash, [exists, ran])
  if (netuid === 0 || got.get(exists) !== '0x01') {
    const all = (await subnets(guard, hash)).filter((n) => n > 0)
    throw new Usage(
      `there is no subnet ${netuid} with an epoch at block ${head}. ${all.length} exist, from ${all[0]} to ${all.at(-1)}`,
    )
  }
  const block = toNumber(got.get(ran))
  if (!block) throw new Usage(`subnet ${netuid} has not run an epoch yet`)
  return { block, head }
}

/** Text that somebody else wrote on the chain: control characters go, so it can neither move a cursor nor start a command in a log. */
export const plainText = (text: string, max = 60): string => {
  const clean = [...text]
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what we remove
    .filter((c) => !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/.test(c))
    .join('')
    .replace(/:(?=:)/g, ': ')
    .trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}
