import { hexToU8a, u8aToHex } from '@polkadot/util'
import { Integrity } from './errors.ts'
import type { Guard, Upstream } from './guard.ts'
import { NodeUnavailable, OfflineRead } from './guard.ts'
import { compactAt, compactOf, RUNTIME_CODE } from './keys.ts'
import type { Hex } from './store.ts'

/** sorts after every key that begins with the text before it */
const END = '~'

/** What is known of the chain's state at one block. */
interface State {
  kv: Map<Hex, Hex | null>
  /** keys that exist, seen in a scan, whose value nobody read */
  bare: Set<Hex>
  /** stretches of the key space, each `(from, to]`, where every existing key is known */
  spans: [from: Hex, to: Hex][]
  sorted?: Hex[] | undefined
}
const newState = (): State => ({ kv: new Map(), bare: new Set(), spans: [] })

const addSpan = (s: State, from: Hex, to: Hex): void => {
  const all = [...s.spans, [from, to] as [Hex, Hex]].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  s.spans = []
  for (const span of all) {
    const last = s.spans.at(-1)
    if (!last || span[0] > last[1]) s.spans.push([...span])
    else if (span[1] > last[1]) last[1] = span[1]
  }
}
const spanAt = (s: State, key: Hex) => s.spans.find(([from, to]) => from <= key && key < to)
const existing = (s: State): Hex[] => {
  s.sorted ??= [...[...s.kv].filter(([, v]) => v !== null).map(([k]) => k), ...s.bare].sort()
  return s.sorted
}
const above = (sorted: readonly Hex[], cursor: Hex): number => {
  let [lo, hi] = [0, sorted.length]
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid]! > cursor) hi = mid
    else lo = mid + 1
  }
  return lo
}

export interface SnapshotManifest {
  version: 1
  netuid: number
  /** written by the subnet's owner: treat it as untrusted text */
  subnetName: string
  /** the block the epoch ran in, and its hash */
  block: number
  blockHash: string
  spec: number
  wasmSha256: string
  /** newest finalized block when the snapshot was made: "can I send this" is answered as of then */
  head: number
  builtAt: string
  keys: number
  knownEmpty: number
  /** stretches of the state that were read whole, so that a scan of them can be answered */
  prefixes: number
  /** mainnet's own values after the epoch, for the check without a network */
  expected: number
  /** what was run while it was made; the same list runs from the file with the network off */
  runs: { text: string; result: string }[]
  bytes: number
  /** of state.bin.gz */
  sha256: string
}

const LIVE = new Set(['chain_getFinalizedHead', 'chain_getHeader'])

/**
 * The chain's answers, kept. It stands where the node stands, so everything above it runs unchanged. A read it does not
 * hold goes to the node and is kept too; without a node it stops the run and names the key. It never says "empty" for
 * something nobody looked up.
 */
export class Snapshot implements Upstream {
  readonly states = new Map<Hex, State>()
  readonly answers = new Map<string, unknown>()
  #node: Upstream | undefined
  /** ask the node first where the chain's newest block is */
  #live: boolean
  /** a trimmed file, used with no node: keys it lacks are left out of an answer for many keys */
  partial = false

  get saved(): boolean {
    return !this.#node
  }

  constructor({ node, live = false }: { node?: Upstream; live?: boolean } = {}) {
    this.#node = node
    this.#live = live
  }

  /** the same content, in front of a node: what it lacks is read there */
  over(node: Upstream | undefined, live = true): Snapshot {
    const s = new Snapshot({ ...(node && { node }), live })
    s.partial = this.partial && !node
    for (const [k, v] of this.states) s.states.set(k, v)
    for (const [k, v] of this.answers) s.answers.set(k, v)
    return s
  }

  /**
   * Forget what nobody read, to make a smaller file. A span says "what I do not list in here is empty", so inside one
   * every stored value has to stay, and only the empty ones may go. Outside a span a forgotten key is unknown again, so
   * it is read from the node or refused offline: never answered as empty.
   */
  prune(hash: Hex, read: ReadonlySet<Hex>): void {
    const s = this.states.get(hash)
    if (!s) return
    for (const [key, value] of s.kv) {
      if (read.has(key) || key === RUNTIME_CODE) continue
      const inSpan = s.spans.some(([from, to]) => from < key && key <= to)
      if (!inSpan || value === null) s.kv.delete(key)
    }
    s.sorted = undefined
  }

  async send(method: string, p: any[]): Promise<any> {
    const hash = { state_queryStorageAt: p[1], state_getStorage: p[1], state_getKeysPaged: p[3] }[method]
    if (hash) return this.#state(method, p, hash)
    const id = JSON.stringify([method, p])
    const known = this.answers.get(id)
    const fresh = this.#live && this.#node && LIVE.has(method)
    if (known !== undefined && !fresh) return known
    try {
      const answer = await this.#ask(method, p)
      this.answers.set(id, answer)
      return answer
    } catch (e) {
      if (known !== undefined && e instanceof NodeUnavailable) return known
      throw e
    }
  }

  #at(hash: Hex): State {
    const s = this.states.get(hash) ?? newState()
    this.states.set(hash, s)
    return s
  }

  async #ask(
    method: string,
    p: any[],
    what = `${method} ${JSON.stringify(p).slice(0, 200)}`,
    key?: Hex,
  ): Promise<any> {
    if (!this.#node) throw new OfflineRead(`the snapshot does not hold ${what}, and the network is off`, key)
    return this.#node.send(method, p)
  }

  async #state(method: string, p: any[], hash: Hex): Promise<any> {
    const s = this.#at(hash)
    if (method === 'state_getKeysPaged') {
      const [prefix, count, cursor] = p as [Hex, number, Hex | undefined]
      // a cursor before the prefix asks for the same keys as none
      const from = cursor && cursor > prefix ? cursor : prefix
      // one that sorts after every key of the prefix has nothing left, and says nothing about the keys in between
      if (!from.startsWith(prefix)) return []
      const known = this.#page(s, prefix, count, from)
      if (known) return known
      const keys: Hex[] = await this.#ask(method, p, `the keys after ${from}`, from)
      for (const k of keys) if (!s.kv.has(k)) s.bare.add(k)
      addSpan(s, from, keys.length < count ? prefix + END : keys.at(-1)!)
      s.sorted = undefined
      return keys
    }
    const keys: Hex[] = method === 'state_getStorage' ? [p[0]] : p[0]
    const lacking = keys.filter((k) => this.#value(s, k) === undefined)
    const leave = this.partial && !this.#node && method === 'state_queryStorageAt'
    if (lacking.length && !leave) {
      const r = await this.#ask('state_queryStorageAt', [lacking, hash], `the key ${lacking[0]}`, lacking[0])
      const got = new Map<Hex, Hex | null>(r[0]?.changes ?? [])
      for (const k of lacking) {
        // left out of the answer: unknown, and it stays that way
        if (!got.has(k)) continue
        s.kv.set(k, got.get(k)!)
        s.bare.delete(k)
      }
      s.sorted = undefined
    }
    if (method === 'state_getStorage') {
      const v = this.#value(s, p[0])
      // the node left it out of its answer: unknown, and unknown is never empty
      if (v === undefined) throw new OfflineRead(`no answer holds the key ${p[0]}`, p[0])
      return v
    }
    const changes = keys.flatMap((k) => {
      const v = this.#value(s, k)
      return v === undefined ? [] : [[k, v]]
    })
    return [{ block: hash, changes }]
  }

  #value(s: State, key: Hex): Hex | null | undefined {
    const v = s.kv.get(key)
    if (v !== undefined || s.bare.has(key)) return v
    const span = s.spans.find(([from, to]) => from < key && key <= to)
    return span ? null : undefined
  }

  #page(s: State, prefix: Hex, count: number, cursor: Hex): Hex[] | undefined {
    const span = spanAt(s, cursor)
    if (!span) return undefined
    const sorted = existing(s)
    const out: Hex[] = []
    for (let i = above(sorted, cursor); i < sorted.length && out.length < count; i++) {
      const k = sorted[i]!
      if (k > span[1] || !k.startsWith(prefix)) break
      out.push(k)
    }
    return out.length === count || span[1] >= prefix + END ? out : undefined
  }
}

// ---- the file

const text = new TextEncoder()
class Writer {
  #parts: Uint8Array[] = []
  bytes(u: Uint8Array) {
    this.#parts.push(compactOf(u.length), u)
  }
  number(n: number) {
    this.#parts.push(compactOf(n))
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.#parts.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of this.#parts) {
      out.set(p, at)
      at += p.length
    }
    return out
  }
}
class Reader {
  #u: Uint8Array
  #at = 0
  constructor(u: Uint8Array) {
    this.#u = u
  }
  number(): number {
    const [after, n] = compactAt(this.#u, this.#at)
    this.#at = after
    return n
  }
  bytes(): Uint8Array {
    const n = this.number()
    this.#at += n
    return this.#u.subarray(this.#at - n, this.#at)
  }
}

const FORMAT = 'dryfork snapshot 1'
const shared = (a: Uint8Array, b: Uint8Array): number => {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a[i] === b[i]) i++
  return i
}
const bare = 1
const empty = 0

/** Everything in one run of bytes: keys sorted, each as what differs from the one before it. */
export function pack(s: Snapshot): Uint8Array {
  const w = new Writer()
  w.bytes(text.encode(FORMAT))
  w.bytes(text.encode(JSON.stringify([...s.answers])))
  const codes = [...new Set([...s.states.values()].map((x) => x.kv.get(RUNTIME_CODE)).filter((c) => !!c))]
  w.number(codes.length)
  for (const c of codes) w.bytes(hexToU8a(c))
  w.number(s.states.size)
  for (const [hash, state] of s.states) {
    w.bytes(hexToU8a(hash))
    w.bytes(text.encode(JSON.stringify(state.spans)))
    w.number(codes.indexOf(state.kv.get(RUNTIME_CODE) ?? '') + 1)
    const keys = [...state.kv.keys(), ...state.bare].filter((k) => k !== RUNTIME_CODE).sort()
    w.number(keys.length)
    let last = new Uint8Array()
    for (const k of keys) {
      const u = hexToU8a(k)
      const n = shared(last, u)
      w.number(n)
      w.bytes(u.subarray(n))
      last = u as Uint8Array<ArrayBuffer>
    }
    for (const k of keys) {
      const v = state.kv.get(k)
      if (v === undefined) w.number(bare)
      else if (v === null) w.number(empty)
      else {
        w.number(2)
        w.bytes(hexToU8a(v))
      }
    }
  }
  return w.done()
}

export function unpack(data: Uint8Array): Snapshot {
  const r = new Reader(data)
  const decode = (u: Uint8Array) => new TextDecoder().decode(u)
  if (decode(r.bytes()) !== FORMAT) throw new Integrity('this is not a snapshot dryfork can read')
  const s = new Snapshot()
  for (const [k, v] of JSON.parse(decode(r.bytes()))) s.answers.set(k, v)
  const codes = Array.from({ length: r.number() }, () => u8aToHex(r.bytes()))
  for (let left = r.number(); left > 0; left--) {
    const state = newState()
    s.states.set(u8aToHex(r.bytes()), state)
    state.spans = JSON.parse(decode(r.bytes()))
    const code = codes[r.number() - 1]
    let last: Uint8Array = new Uint8Array()
    const keys = Array.from({ length: r.number() }, () => {
      const n = r.number()
      const rest = r.bytes()
      const u = new Uint8Array(n + rest.length)
      u.set(last.subarray(0, n))
      u.set(rest, n)
      last = u
      return u8aToHex(u)
    })
    for (const k of keys) {
      const kind = r.number()
      if (kind === bare) state.bare.add(k)
      else state.kv.set(k, kind === empty ? null : u8aToHex(r.bytes()))
    }
    if (code) state.kv.set(RUNTIME_CODE, code)
  }
  return s
}

const through = async (u: Uint8Array, by: CompressionStream | DecompressionStream) =>
  new Uint8Array(
    await new Response(
      new Blob([u as Uint8Array<ArrayBuffer>]).stream().pipeThrough(by as any),
    ).arrayBuffer(),
  )
const sha256Hex = async (u: Uint8Array): Promise<string> =>
  u8aToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', u as Uint8Array<ArrayBuffer>))).slice(2)

export type SnapshotFacts = Pick<
  SnapshotManifest,
  'netuid' | 'subnetName' | 'block' | 'blockHash' | 'spec' | 'head' | 'runs'
>

export async function sealSnapshot(
  s: Snapshot,
  facts: SnapshotFacts,
): Promise<{ manifest: SnapshotManifest; file: Uint8Array }> {
  const file = await through(pack(s), new CompressionStream('gzip'))
  const values = [...s.states.values()].flatMap((x) => [...x.kv.values()])
  // an addition to another snapshot holds no runtime of its own
  const code = [...s.states.values()].map((x) => x.kv.get(RUNTIME_CODE)).find((c) => !!c)
  return {
    file,
    manifest: {
      version: 1,
      ...facts,
      wasmSha256: code ? await sha256Hex(hexToU8a(code)) : '',
      builtAt: new Date().toISOString(),
      keys: values.length,
      knownEmpty: values.filter((v) => v === null).length,
      prefixes: [...s.states.values()].reduce((n, x) => n + x.spans.length, 0),
      expected: s.states.get(facts.blockHash)?.kv.size ?? 0,
      bytes: file.length,
      sha256: await sha256Hex(file),
    },
  }
}

/** Nothing of a file is used before its checksum is right. */
export async function openSnapshot(m: SnapshotManifest, file: Uint8Array): Promise<Snapshot> {
  if (m.version !== 1) throw new Integrity(`this snapshot has format ${m.version}; dryfork reads format 1`)
  const found = await sha256Hex(file)
  if (found !== m.sha256)
    throw new Integrity(
      `the snapshot of subnet ${m.netuid} is damaged or was changed: its SHA-256 is ${found}, and the manifest says ${m.sha256}`,
    )
  return unpack(await through(file, new DecompressionStream('gzip')))
}

/**
 * Put the runtime back where the chain keeps it. Several small snapshots share one runtime file, so theirs comes apart.
 * It decides who is paid: it has to be the file the snapshot was made with.
 */
export async function addRuntime(m: SnapshotManifest, s: Snapshot, wasm: Uint8Array): Promise<void> {
  // files made before the manifest named it carry an empty hash
  if (m.wasmSha256 && (await sha256Hex(wasm)) !== m.wasmSha256)
    throw new Integrity(`the runtime file for spec ${m.spec} is not the one this snapshot was made with`)
  const code = u8aToHex(wasm)
  for (const [hash, state] of s.states)
    if (hash !== m.blockHash && !state.kv.has(RUNTIME_CODE)) state.kv.set(RUNTIME_CODE, code)
}

/** Read stored values again from a public node, at the same block hashes, and count those that differ. */
export async function verifySnapshot(
  s: Snapshot,
  m: SnapshotManifest,
  guard: Guard,
  { sample = 200, random = Math.random } = {},
): Promise<{ sampled: number; expected: number; different: Hex[] }> {
  const different: Hex[] = []
  const check = async (hash: Hex, keys: Hex[]) => {
    const { kv } = s.states.get(hash)!
    for (let i = 0; i < keys.length; i += 1000) {
      const part = keys.slice(i, i + 1000)
      const r = await guard.send('state_queryStorageAt', [part, hash])
      const got = new Map<Hex, Hex | null>(r[0]?.changes ?? [])
      for (const k of part) if (got.get(k) !== kv.get(k)) different.push(k)
    }
  }
  const all = [...s.states].flatMap(([hash, x]) =>
    hash === m.blockHash ? [] : [...x.kv.keys()].filter((k) => k !== RUNTIME_CODE).map((k) => [hash, k]),
  )
  // without putting back: "sampled" counts that many different values
  const picked = [...all]
  const size = Math.min(sample, picked.length)
  for (let i = 0; i < size; i++) {
    const j = i + Math.floor(random() * (picked.length - i))
    ;[picked[i], picked[j]] = [picked[j]!, picked[i]!]
  }
  picked.length = size
  for (const hash of new Set(picked.map(([h]) => h!)))
    await check(hash, [...new Set(picked.filter(([h]) => h === hash).map(([, k]) => k!))])
  const expected = [...(s.states.get(m.blockHash)?.kv.keys() ?? [])]
  if (expected.length) await check(m.blockHash, expected)
  return { sampled: picked.length, expected: expected.length, different }
}
