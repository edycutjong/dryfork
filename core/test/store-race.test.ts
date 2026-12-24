import { expect, it } from 'vitest'
import type { Guard, Hex } from '../src/index.ts'
import { Store } from '../src/store.ts'

it('knows a key is empty when its whole map was loaded while the key was being asked for', async () => {
  const map = `0x${'ab'.repeat(32)}` as Hex
  const there = `${map}01` as Hex
  const empty = `${map}02` as Hex
  const guard = {
    partial: false,
    send: async (method: string, [keys]: any[]) =>
      method === 'state_getKeysPaged'
        ? [there]
        : [{ changes: keys.map((k: Hex) => [k, k === there ? '0x07' : null]) }],
  } as unknown as Guard
  const store = new Store(guard, '0x00')
  store.onMiss = async () => void (await store.loadPrefix(map))
  expect(await store.get(empty)).toBeNull()
  expect(store.failures).toEqual([])
  expect(await store.get(there)).toBe('0x07')
})
