/** A snapshot trimmed for the web page holds a part of the state. What it lacks must stay unknown, never "empty". */
import { describe, expect, it } from 'vitest'
import { Guard, OfflineRead, Snapshot, Store } from '../src/index.ts'
import type { Hex } from '../src/store.ts'

const HASH: Hex = `0x${'11'.repeat(32)}`
const key = (n: number): Hex => `0x${'ab'.repeat(32)}${n.toString(16).padStart(8, '0')}`

/** a node that holds three keys: one with a value, one empty, one with a value nobody reads */
const node = {
  async send(method: string, p: any[]) {
    if (method !== 'state_queryStorageAt') throw new Error(method)
    const held: Record<Hex, Hex | null> = { [key(1)]: '0x01', [key(2)]: null, [key(3)]: '0x03' }
    return [{ block: HASH, changes: (p[0] as Hex[]).map((k) => [k, held[k] ?? null]) }]
  },
}

async function trimmed() {
  const full = new Snapshot({ node })
  await full.send('state_queryStorageAt', [[key(1), key(2), key(3)], HASH])
  full.prune(HASH, new Set([key(1), key(2)]))
  const alone = new Snapshot()
  for (const [h, s] of full.states) alone.states.set(h, s)
  alone.partial = true
  return alone
}

describe('a trimmed snapshot with no node', () => {
  it('answers what was read, and keeps a known empty value empty', async () => {
    const store = new Store(new Guard({ upstream: await trimmed() }), HASH)
    await store.loadKeys([key(1), key(2), key(3)])
    expect(await store.get(key(1))).toBe('0x01')
    expect(await store.get(key(2))).toBe(null)
  })

  it('refuses a forgotten key by name, however it is asked', async () => {
    const store = new Store(new Guard({ upstream: await trimmed() }), HASH)
    // loading ahead leaves it unknown ...
    await store.loadKeys([key(1), key(3)])
    expect(store.kv.has(key(3))).toBe(false)
    // ... and reading it is refused, not answered with nothing
    await expect(store.get(key(3))).rejects.toBeInstanceOf(OfflineRead)
    await expect(store.get(key(9))).rejects.toBeInstanceOf(OfflineRead)
  })

  it('without the flag, a batch with a forgotten key is refused whole', async () => {
    const s = await trimmed()
    s.partial = false
    await expect(s.send('state_queryStorageAt', [[key(1), key(3)], HASH])).rejects.toBeInstanceOf(OfflineRead)
  })

  it('with a node behind it, the forgotten key is read from the node', async () => {
    const over = (await trimmed()).over(node, false)
    const store = new Store(new Guard({ upstream: over }), HASH)
    expect(await store.get(key(3))).toBe('0x03')
  })
})
