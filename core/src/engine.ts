import { Api, Block, Blockchain } from '@acala-network/chopsticks-core'
import { stringToU8a, u8aConcat, u8aToHex } from '@polkadot/util'
import { Guard, NoBlock } from './guard.ts'
import type { Entries, Entry } from './keys.ts'
import { RUNTIME_CODE, readEntries, toNumber, u64le } from './keys.ts'
import { Layer } from './layer.ts'
import type { Hex } from './store.ts'
import { MAP_LENGTH, Store } from './store.ts'

/** keeps what was read at a block for the next run; the core works without one */
export interface Cache {
  load(store: Store): Promise<boolean>
  save(store: Store): Promise<void>
}

export interface MainnetBlock {
  number: number
  hash: Hex
  header: any
  extrinsics: Hex[]
}

export interface Fork {
  guard: Guard
  store: Store
  chain: Blockchain
  /** the state the fork starts from: mainnet after `block` */
  base: Block
  layer: Layer
  block: number
  hash: Hex
  spec: number
  registry: any
  entries: Entries
  byPrefix: Map<Hex, Entry>
  entry(name: string): Entry
  has(name: string): boolean
}

/** What Chopsticks takes for "the node": state at the fork's block comes from the store. */
class StoreProvider {
  hasSubscriptions = false
  isReady = Promise.resolve()
  readonly guard: Guard
  readonly store: Store
  constructor(guard: Guard, store: Store) {
    this.guard = guard
    this.store = store
  }
  on() {
    return () => {}
  }
  async connect() {}
  async disconnect() {}
  async send(method: string, p: any[]): Promise<any> {
    try {
      return await this.#answer(method, p)
    } catch (e) {
      this.store.failures.push(e as Error)
      throw e
    }
  }
  async #answer(method: string, p: any[]): Promise<any> {
    const { store } = this
    if (method === 'state_getStorage' && p[1] === store.hash) return store.get(p[0])
    if (method === 'state_getKeysPaged' && p[3] === store.hash) return store.page(p[0], p[1], p[2] ?? p[0])
    if (method === 'state_queryStorageAt' && p[1] === store.hash) {
      const changes = await Promise.all(p[0].map(async (k: Hex) => [k, await store.get(k)]))
      return [{ block: store.hash, changes }]
    }
    return this.guard.send(method, p)
  }
}

export interface OpenOptions {
  block: number
  guard?: Guard
  cache?: Cache
  /** another fork of the same chain: its runtime is used again if the version is the same */
  sibling?: Fork
  /** how Chopsticks builds blocks by itself; only the local node needs this */
  chain?: { buildBlockMode: any; inherentProviders: any[] }
}

/** Fork mainnet as it was after `block`, with that block's own runtime. */
export async function openFork({
  block,
  guard = new Guard(),
  cache,
  sibling,
  chain: how,
}: OpenOptions): Promise<Fork> {
  const hash: Hex | null = await guard.send('chain_getBlockHash', [block])
  if (!hash) throw new NoBlock(`block ${block} does not exist yet`)
  const store = new Store(guard, hash)
  await cache?.load(store)
  if (sibling && !store.kv.has(RUNTIME_CODE)) {
    // a runtime never changes without a new version number, so the same version is the same binary
    const { specVersion } = await guard.send('state_getRuntimeVersion', [hash])
    if (specVersion === sibling.spec) store.kv.set(RUNTIME_CODE, await sibling.store.get(RUNTIME_CODE))
  }
  const chain = new Blockchain({
    api: new Api(new StoreProvider(guard, store) as any),
    buildBlockMode: 'Manual' as any,
    inherentProviders: [],
    header: { hash: hash as `0x${string}`, number: block },
    mockSignatureHost: true,
    allowUnresolvedImports: true,
    maxMemoryBlockCount: 100,
    registeredTypes: {},
    ...how,
  })
  const base = chain.head
  const known = await describe(base)
  guard.nameOf = (key) => known.byPrefix.get(key.slice(0, MAP_LENGTH))?.full
  return { guard, store, chain, base, layer: new Layer(store), block, hash, ...known }
}

export async function mainnetBlock(guard: Guard, number: number): Promise<MainnetBlock> {
  const hash = await guard.send('chain_getBlockHash', [number])
  if (!hash) throw new NoBlock(`block ${number} does not exist yet`)
  const { block } = await guard.send('chain_getBlock', [hash])
  return { number, hash, header: block.header, extrinsics: block.extrinsics }
}

/** fork state plus one layer of changes, as a block Chopsticks can run on */
export const blockOn = (f: Fork, layer: Layer, number = f.block, hash = f.hash): Block =>
  new Block(f.chain, number, hash as `0x${string}`, f.base, {
    header: undefined as any,
    extrinsics: [],
    storage: layer as any,
  })

/**
 * Ask the runtime. When it needed something the node or the snapshot could not give, the engine reports only the text of
 * that; the caller gets the error itself, so that it is not taken for a fault of the change.
 */
export async function ask(f: Fork, block: Block, method: string, args: Hex[]) {
  try {
    return await block.call(method, args as `0x${string}`[])
  } catch (e) {
    throw readFailure(f, e) ?? e
  }
}
const readFailure = (f: Fork, e: unknown): Error | undefined => {
  const text = String((e as Error)?.message ?? e)
  return f.store.failures.findLast((x) => x === e || (x.message !== '' && text.includes(x.message)))
}

export interface Built {
  number: number
  /** state after the block */
  layer: Layer
  /** what this block wrote */
  diff: Map<Hex, Hex | null>
  /** outcome of each transaction: the runtime's answer, or why it could not run here */
  outcomes: string[]
}

/** what a layer holds under a key; null when nothing is stored */
export const stored = async (layer: Layer, key: Hex): Promise<Hex | null> => {
  const v = await layer.get(key)
  return !v || v === 'Deleted' ? null : v
}
/** the same, but where nothing is stored: what the runtime reads instead */
export const effective = async (f: Fork, layer: Layer, name: string, ...parts: Uint8Array[]) => {
  const e = f.entry(name)
  return (await stored(layer, e.key(...parts))) ?? e.fallback
}

/** The same fork seen through another runtime: names, types and calls come from the new binary. */
export async function withRuntime(f: Fork, code: Hex): Promise<Fork> {
  const layer = f.layer.fork([[RUNTIME_CODE, code]])
  const base = new Block(f.chain, f.block, f.hash as `0x${string}`, undefined, {
    header: undefined as any,
    extrinsics: [],
    storage: layer as any,
  })
  return { ...f, base, layer, ...(await describe(base)) }
}

async function describe(base: Block) {
  const registry: any = await base.registry
  const entries = readEntries(registry)
  return {
    spec: (await base.runtimeVersion).specVersion,
    registry,
    entries,
    byPrefix: new Map([...entries.values()].map((e) => [e.prefix, e])),
    has: (name: string) => entries.has(name.includes('.') ? name : `SubtensorModule.${name}`),
    entry: (name: string) => {
      const e = entries.get(name.includes('.') ? name : `SubtensorModule.${name}`)
      if (!e) throw new Error(`this runtime has no storage called ${name}`)
      return e
    },
  }
}

const placeholderHash = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`
const AURA_LOG = '0x06'
export const applied = (outcome: string): boolean => outcome.startsWith('0x00')

/**
 * Build the next block. With `like`, it gets mainnet's own slot and timestamp; without it, the next slot,
 * twelve seconds later. `transactions` run after the timestamp, in order.
 */
export async function buildBlock(
  f: Fork,
  parent: { number: number; hash: Hex; layer: Layer },
  { like, transactions = [] }: { like?: MainnetBlock; transactions?: Hex[] } = {},
): Promise<Built> {
  const number = parent.number + 1
  const read = async (name: string) => {
    const v = await parent.layer.get(f.entry(name).key())
    return v === 'Deleted' ? undefined : v
  }
  let logs: Hex[]
  let timestamp: Hex
  if (like) {
    logs = like.header.digest.logs.filter((l: Hex) => l.startsWith(AURA_LOG))
    timestamp = like.extrinsics[0]!
  } else {
    const slot = toNumber(await read('Aura.CurrentSlot')) + 1
    logs = [u8aToHex(u8aConcat(new Uint8Array([6]), stringToU8a('aura'), new Uint8Array([32]), u64le(slot)))]
    const now = toNumber(await read('Timestamp.Now')) + 12_000
    timestamp = f.registry.createType('Extrinsic', (await f.base.meta).tx.timestamp!.set!(now)).toHex()
  }
  const zero = `0x${'00'.repeat(32)}`
  const header = f.registry.createType('Header', {
    parentHash: parent.hash,
    number,
    stateRoot: zero,
    extrinsicsRoot: zero,
    digest: { logs },
  })
  const work = new Block(
    f.chain,
    number,
    placeholderHash(number) as `0x${string}`,
    blockOn(f, parent.layer, parent.number, parent.hash),
    {
      header,
      extrinsics: [],
      storage: parent.layer as any,
    },
  )
  const keep = (diff: [Hex, Hex | null][]) => work.pushStorageLayer().setAll(diff as any)

  keep((await ask(f, work, 'Core_initialize_block', [header.toHex()])).storageDiff)
  const inherent = await ask(f, work, 'BlockBuilder_apply_extrinsic', [timestamp])
  if (!inherent.result.startsWith('0x0000'))
    throw new Error(`the runtime refused the timestamp: ${inherent.result}`)
  keep(inherent.storageDiff)
  const outcomes: string[] = []
  for (const tx of transactions) {
    try {
      const r = await ask(f, work, 'BlockBuilder_apply_extrinsic', [tx])
      outcomes.push(r.result)
      if (applied(r.result)) keep(r.storageDiff)
    } catch (e) {
      if (readFailure(f, e)) throw e
      // for example a host function Chopsticks does not have, needed by drand.writePulse
      outcomes.push(`cannot run here: ${String((e as Error).message).slice(0, 160)}`)
    }
  }
  keep((await ask(f, work, 'BlockBuilder_finalize_block', [])).storageDiff)

  const diff = new Map(Object.entries(await work.storageDiff()) as [Hex, Hex | null][])
  return { number, layer: parent.layer.fork(diff), diff, outcomes }
}
