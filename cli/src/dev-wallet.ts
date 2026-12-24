import {
  closeSync,
  constants,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeSync,
} from 'node:fs'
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
  const held = new Map<string, number>()
  try {
    // each file is checked and later written through the same open file, so another one cannot take its place in between
    for (const [name] of files) {
      const fd = openOurs(join(folder, name), open.ss58Address)
      if (fd !== undefined) held.set(name, fd)
    }
    mkdirSync(join(folder, 'hotkeys'), { recursive: true, mode: 0o700 })
    for (const [name, value] of files) {
      const fd = held.get(name) ?? openSync(join(folder, name), 'wx', 0o600) // new, or it fails
      held.set(name, fd)
      ftruncateSync(fd)
      writeSync(fd, JSON.stringify(value), 0)
    }
  } finally {
    for (const fd of held.values()) closeSync(fd)
  }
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

/**
 * Opens a file that holds the test key, to write it again; undefined when there is none.
 * Refuses one that is anything else: a link, an encrypted or an unreadable file included.
 */
function openOurs(file: string, ours: string): number | undefined {
  let fd: number
  try {
    // a link would carry the write somewhere else (Windows has no O_NOFOLLOW, hence the second look below)
    fd = openSync(file, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0))
  } catch (e) {
    if (missing(e)) return
    if ((e as NodeJS.ErrnoException).code === 'ELOOP') refuse(file, 'is a link')
    refuse(file, 'cannot be opened')
  }
  try {
    if (lstatSync(file).isSymbolicLink()) refuse(file, 'is a link')
    if (addressIn(fd) !== ours) refuse(file, 'holds a key that is not the public test key')
    return fd
  } catch (e) {
    closeSync(fd)
    throw e
  }
}

const addressIn = (fd: number): unknown => {
  try {
    return JSON.parse(readFileSync(fd, 'utf8'))?.ss58Address
  } catch {
    return
  }
}
