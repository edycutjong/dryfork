import type { Guard } from './guard.ts'
import { OfflineRead } from './guard.ts'

export type Hex = string
/** A map is identified by its first 32 bytes: 2 characters of "0x" plus 64 of pallet and name. */
export const MAP_LENGTH = 66
const PAGE = 1000

export interface Range {
  map: Hex
  from: Hex
  to: Hex
  /** true when the scan reached the end of the map */
  end: boolean
  keys: Hex[]
}

export interface StoreData {
  kv: [Hex, Hex | null][]
  prefixes: Hex[]
  /** for a prefix loaded whole: the first key that follows it in the same map */
  after: Record<Hex, Hex>
  ranges: Range[]
}

/** The node names every key it was asked for, empty ones too. A key it leaves out is unknown, not empty. */
export const answered = (got: Map<Hex, Hex | null>, key: Hex): Hex | null => {
  const value = got.get(key)
  if (value === undefined) throw new Error(`the node left a key out of its answer: ${key}`)
  return value
}

const firstAbove = (sorted: readonly Hex[], cursor: Hex): number => {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid]! > cursor) hi = mid
    else lo = mid + 1
  }
  return lo
}

/**
 * Everything known about the chain's state at one block. A key is either known, known to be empty,
 * or fetched: the store never answers "empty" for a key nobody looked up.
 */
export class Store {
  readonly guard: Guard
  readonly hash: Hex
  readonly kv = new Map<Hex, Hex | null>()
  /** reads that failed, kept because the engine passes on their text only */
  readonly failures: Error[] = []
  /** reads the loader did not foresee; each one costs a round trip */
  misses: { kind: 'get' | 'scan'; key: Hex }[] = []
  /** called before a missed key is fetched, so that its relatives can come along in the same request */
  onMiss: ((key: Hex) => Promise<void>) | undefined
  #prefixes = new Map<Hex, Hex[] | undefined>()
  #after = new Map<Hex, Hex>()
  #ranges: Range[] = []

  constructor(guard: Guard, hash: Hex) {
    this.guard = guard
    this.hash = hash
  }

  has(key: Hex): boolean {
    return this.kv.has(key) || this.covering(key) !== undefined
  }

  /** the loaded prefix that contains this key or prefix, if there is one */
  covering(key: Hex): Hex | undefined {
    for (let n = MAP_LENGTH; n <= key.length; n += 2) {
      const p = key.slice(0, n)
      if (this.#prefixes.has(p)) return p
    }
    return undefined
  }

  /** every stored key below a prefix that was loaded whole */
  under(prefix: Hex): Hex[] {
    let list = this.#prefixes.get(prefix)
    if (!list) {
      if (!this.#prefixes.has(prefix)) throw new Error(`prefix was never loaded: ${prefix}`)
      list = [...this.kv].filter(([k, v]) => v !== null && k.startsWith(prefix)).map(([k]) => k)
      list.sort()
      this.#prefixes.set(prefix, list)
    }
    return list
  }

  async loadKeys(keys: Iterable<Hex>): Promise<number> {
    const todo = [...new Set(keys)].filter((k) => !this.has(k))
    const jobs: Promise<void>[] = []
    for (let i = 0; i < todo.length; i += PAGE) {
      const part = todo.slice(i, i + PAGE)
      jobs.push(
        this.guard.send('state_queryStorageAt', [part, this.hash]).then((r) => {
          const got = new Map<Hex, Hex | null>(r[0]?.changes ?? [])
          for (const k of part) {
            // a trimmed snapshot may not hold a key we load ahead: it stays unknown, and get() refuses it
            if (this.guard.partial && !got.has(k)) continue
            this.kv.set(k, answered(got, k))
          }
        }),
      )
    }
    await Promise.all(jobs)
    return todo.length
  }

  /** Load all keys below a prefix with their values, plus the first key after it. Returns -1 above `max`. */
  async loadPrefix(prefix: Hex, max = 20_000): Promise<number> {
    if (this.covering(prefix)) return 0
    const map = prefix.slice(0, MAP_LENGTH)
    const found: Hex[] = []
    let cursor = prefix
    let next: Hex | undefined
    for (;;) {
      const page: Hex[] = await this.guard.send('state_getKeysPaged', [map, PAGE, cursor, this.hash])
      const outside = page.findIndex((k) => !k.startsWith(prefix))
      for (const k of outside < 0 ? page : page.slice(0, outside)) found.push(k)
      if (outside >= 0) next = page[outside]
      if (next !== undefined || page.length < PAGE) break
      if (found.length >= max) return -1
      cursor = page.at(-1)!
    }
    await this.loadKeys(found)
    this.#prefixes.set(prefix, found.sort())
    if (next) this.#after.set(prefix, next)
    return found.length
  }

  async get(key: Hex): Promise<Hex | null> {
    const known = this.kv.get(key)
    if (known !== undefined) return known
    if (this.covering(key)) return null
    this.misses.push({ kind: 'get', key })
    try {
      // relatives save requests; a snapshot need not hold them, and only the key itself has to be there
      await this.onMiss?.(key).catch((e) => {
        if (!(e instanceof OfflineRead)) throw e
      })
      await this.loadKeys([key])
      // its whole map may have arrived while we asked: then the key is known, and known to be empty
      if (!this.kv.has(key) && this.covering(key)) return null
      // unknown is never empty
      if (this.kv.get(key) === undefined)
        throw new OfflineRead(
          this.guard.partial
            ? `the snapshot does not hold the key ${key}, and the network is off`
            : `the value of the key ${key} was never read, so it is not known`,
          key,
        )
    } catch (e) {
      this.failures.push(e as Error)
      throw e
    }
    return this.kv.get(key) ?? null
  }

  /**
   * Keys of a map that follow a cursor, in the chain's order. The cursor need not exist. The answer may be
   * shorter than `count`, but it is empty only at the end of `prefix`, never at the end of what we loaded.
   */
  async page(prefix: Hex, count: number, cursor: Hex): Promise<Hex[]> {
    const pick = (list: readonly Hex[]) => {
      const i = firstAbove(list, cursor)
      return list.slice(i, i + count).filter((k) => k.startsWith(prefix))
    }
    const whole = this.covering(prefix)
    if (whole) return pick(this.under(whole))
    const part = this.covering(cursor)
    if (part) {
      const keys = pick(this.under(part))
      const next = this.#after.get(part)
      if (keys.length < count && next?.startsWith(prefix)) keys.push(next)
      return keys
    }
    return pick((await this.#range(prefix, cursor)).keys)
  }

  async #range(map: Hex, cursor: Hex): Promise<Range> {
    const known = this.#ranges.find((r) => r.map === map && cursor >= r.from && (cursor < r.to || r.end))
    if (known) return known
    this.misses.push({ kind: 'scan', key: cursor })
    const keys: Hex[] = await this.guard.send('state_getKeysPaged', [map, PAGE, cursor, this.hash])
    await this.loadKeys(keys)
    const range = { map, from: cursor, to: keys.at(-1) ?? cursor, end: keys.length < PAGE, keys }
    this.#ranges.push(range)
    return range
  }

  /** load ahead the part of a big map that follows a cursor */
  async loadRange(map: Hex, cursor: Hex): Promise<Hex[]> {
    const before = this.misses.length
    const { keys } = await this.#range(map, cursor)
    this.misses.length = before
    return keys.slice(firstAbove(keys, cursor))
  }

  toData(): StoreData {
    return {
      kv: [...this.kv],
      prefixes: [...this.#prefixes.keys()],
      after: Object.fromEntries(this.#after),
      ranges: this.#ranges,
    }
  }

  fromData(d: StoreData): this {
    for (const [k, v] of d.kv) this.kv.set(k, v)
    for (const p of d.prefixes) this.#prefixes.set(p, undefined)
    for (const [k, v] of Object.entries(d.after)) this.#after.set(k, v)
    this.#ranges = d.ranges
    return this
  }
}
