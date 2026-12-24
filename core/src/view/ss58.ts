import { blake2b } from '@noble/hashes/blake2.js'

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
/** Bittensor's addresses use the general Substrate prefix, 42 */
const PREFIX = 42
const WORD = new TextEncoder().encode('SS58PRE')

/** An account as wallets and explorers write it, "5…". A page can use it without loading a key library. */
export function ss58(hex: string): string {
  const key = Uint8Array.from(hex.slice(2).match(/../g) ?? [], (b) => Number.parseInt(b, 16))
  const body = Uint8Array.from([PREFIX, ...key])
  const check = blake2b(Uint8Array.from([...WORD, ...body]), { dkLen: 64 }).slice(0, 2)
  let x = [...body, ...check].reduce((sum, b) => sum * 256n + BigInt(b), 0n)
  let out = ''
  for (; x > 0n; x /= 58n) out = ALPHABET[Number(x % 58n)] + out
  return out
}
