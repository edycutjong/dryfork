import type { Hex, Store } from './store.ts'
import { MAP_LENGTH } from './store.ts'

export type Diff = Iterable<readonly [Hex, Hex | null | undefined]>
const DELETED = 'Deleted'

/**
 * One layer of changes over the store, updated in place. Chopsticks stacks a layer per block; a long run
 * would search through all of them, so a branch keeps a single one. It has the shape of Chopsticks'
 * StorageLayer and is handed to its Block as base storage.
 */
export class Layer {
  readonly store: Store
  readonly changes: Map<Hex, Hex | null>
  #sorted = new Map<Hex, Hex[]>()

  constructor(store: Store, changes: Map<Hex, Hex | null> = new Map()) {
    this.store = store
    this.changes = changes
  }

  fork(diff: Diff = []): Layer {
    return new Layer(this.store, new Map(this.changes)).apply(diff)
  }

  apply(diff: Diff): this {
    for (const [key, raw] of diff) {
      const value = raw && raw !== DELETED ? raw : null
      const before = this.changes.get(key)
      if (before === undefined || (before === null) !== (value === null))
        this.#sorted.delete(key.slice(0, MAP_LENGTH))
      this.changes.set(key, value)
    }
    return this
  }

  deleted(key: Hex): boolean {
    return this.changes.get(key) === null
  }

  async get(key: Hex, _cache?: boolean): Promise<string | undefined> {
    const own = this.changes.get(key)
    if (own !== undefined) return own ?? DELETED
    return (await this.store.get(key)) ?? undefined
  }

  getMany(keys: Hex[], _cache?: boolean): Promise<(string | undefined)[]> {
    return Promise.all(keys.map((k) => this.get(k)))
  }

  async findNextKey(prefix: Hex, cursor: Hex, best?: Hex): Promise<Hex | undefined> {
    let remote: Hex | undefined
    let at = cursor
    do {
      remote = (await this.store.page(prefix, 1, at))[0]
      if (remote) at = remote
    } while (remote && this.changes.get(remote) === null)
    const candidates = [remote, this.#ownNext(prefix, cursor), best].filter((k) => k !== undefined)
    return candidates.sort()[0]
  }

  async getKeysPaged(prefix: Hex, count: number, cursor: Hex): Promise<Hex[]> {
    const out: Hex[] = []
    let at = !cursor || cursor === '0x' ? prefix : cursor
    while (out.length < count) {
      const key = await this.findNextKey(prefix, at)
      if (!key) break
      out.push(key)
      at = key
    }
    return out
  }

  async mergeInto(into: Record<Hex, Hex | null>): Promise<void> {
    for (const [k, v] of this.changes) into[k] = v
  }

  #ownNext(prefix: Hex, cursor: Hex): Hex | undefined {
    const map = prefix.slice(0, MAP_LENGTH)
    let keys = this.#sorted.get(map)
    if (!keys) {
      keys = [...this.changes].filter(([k, v]) => v !== null && k.startsWith(map)).map(([k]) => k)
      keys.sort()
      this.#sorted.set(map, keys)
    }
    let lo = 0
    let hi = keys.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (keys[mid]! > cursor) hi = mid
      else lo = mid + 1
    }
    const key = keys[lo]
    return key?.startsWith(prefix) ? key : undefined
  }
}
