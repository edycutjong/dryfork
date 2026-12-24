import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Unsafe } from '@dryfork/core'
import { hexToU8a, u8aToHex } from '@polkadot/util'
import {
  cryptoWaitReady,
  encodeAddress,
  keyExtractSuri,
  keyFromPath,
  mnemonicToMiniSecret,
  sr25519PairFromSeed,
} from '@polkadot/util-crypto'

/** Substrate's published development phrase. Everybody knows it, so nothing real may ever belong to its accounts. */
const DEV_PHRASE = 'bottom drive obey lake curtain smoke basket hold race lonely fit walk'
export const DEV_WALLET = 'alice'

export const address = (publicKey: string | Uint8Array): string =>
  encodeAddress(typeof publicKey === 'string' ? hexToU8a(publicKey) : publicKey, 42)

export async function devKey(name: 'Alice' | 'Bob') {
  await cryptoWaitReady()
  const { path } = keyExtractSuri(`${DEV_PHRASE}//${name}`)
  return keyFromPath(sr25519PairFromSeed(mnemonicToMiniSecret(DEV_PHRASE)), path, 'sr25519')
}

/** The two libraries write the same key differently: polkadot-js multiplies the scalar by eight, btcli's does not. */
const asBtcliKey = (secret: Uint8Array): Uint8Array => {
  let scalar = 0n
  for (let i = 31; i >= 0; i--) scalar = (scalar << 8n) | BigInt(secret[i]!)
  scalar >>= 3n
  const out = secret.slice()
  for (let i = 0; i < 32; i++, scalar >>= 8n) out[i] = Number(scalar & 255n)
  return out
}

/** A wallet folder in btcli's own format that holds //Alice as coldkey and hotkey, and nothing else. */
export async function writeDevWallet(home: string): Promise<void> {
  const { publicKey, secretKey } = await devKey('Alice')
  const open = {
    accountId: u8aToHex(publicKey),
    publicKey: u8aToHex(publicKey),
    ss58Address: address(publicKey),
    cryptoType: 1,
    accountType: 'standard',
    signingScheme: 'sr25519',
  }
  const secret = { ...open, privateKey: u8aToHex(asBtcliKey(secretKey)) }
  const folder = join(home, '.bittensor', 'wallets', DEV_WALLET)
  const files: [string, object][] = [
    ['coldkey', secret],
    ['coldkeypub.txt', open],
    [join('hotkeys', 'default'), secret],
    [join('hotkeys', 'defaultpub.txt'), open],
  ]
  // a wallet of yours may be called "alice" too: the whole folder is looked at before anything is written
  const ours = new Set(['hotkeys', ...files.map(([name]) => name)])
  for (const name of [...listed(folder), ...listed(join(folder, 'hotkeys')).map((n) => join('hotkeys', n))])
    if (!ours.has(name)) refuse(join(folder, name), 'is not a file of the public test wallet')
  for (const [name] of files) keepOtherKeys(join(folder, name), open.ss58Address)
  mkdirSync(join(folder, 'hotkeys'), { recursive: true, mode: 0o700 })
  for (const [name, value] of files) writeFileSync(join(folder, name), JSON.stringify(value), { mode: 0o600 })
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'

const listed = (folder: string): string[] => {
  try {
    return readdirSync(folder)
  } catch (e) {
    if (missing(e)) return []
    throw e
  }
}

function refuse(file: string, why: string): never {
  throw new Unsafe(`${file} ${why}. dryfork writes nothing there: give --wallet-home a new folder`)
}

/** Refuses a file that exists and is anything but the test key: a link, an encrypted or an unreadable file included. */
function keepOtherKeys(file: string, ours: string): void {
  let theirs: unknown
  try {
    // a link would carry the write somewhere else
    if (lstatSync(file).isSymbolicLink()) refuse(file, 'is a link')
    theirs = JSON.parse(readFileSync(file, 'utf8'))?.ss58Address
  } catch (e) {
    if (missing(e)) return
    if (e instanceof Unsafe) throw e
  }
  if (theirs !== ours) refuse(file, 'holds a key that is not the public test key')
}
