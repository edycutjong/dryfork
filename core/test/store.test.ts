import { describe, expect, it } from 'vitest'
import { Guard } from '../src/guard.ts'
import { Layer } from '../src/layer.ts'
import { Store } from '../src/store.ts'
import { FakeNode } from './fake.ts'

const MAP = `0x${'ab'.repeat(32)}`
const OTHER = `0x${'cd'.repeat(32)}`
const key = (sub: string, id: string) => `${MAP}${sub}${id}`
const STATE = {
  [key('01', 'aa')]: '0x01',
  [key('01', 'bb')]: '0x02',
  [key('02', 'aa')]: '0x03',
  [key('04', 'aa')]: '0x04',
  [`${OTHER}00`]: '0x05',
}
const open = (offline = false) => {
  const node = new FakeNode(STATE)
  return { node, store: new Store(new Guard({ upstream: node, offline }), '0xhash') }
}
const walk = async (from: { page: Store['page'] }, prefix: string, start = prefix) => {
  const out: string[] = []
  for (let k = (await from.page(prefix, 1, start))[0]; k; k = (await from.page(prefix, 1, k))[0]) out.push(k)
  return out
}

describe('what is known about the chain', () => {
  it('asks for a key it never saw instead of calling it empty', async () => {
    const { node, store } = open()
    expect(await store.get(key('01', 'aa'))).toBe('0x01')
    expect(node.log).toEqual(['state_queryStorageAt'])
    expect(store.misses).toEqual([{ kind: 'get', key: key('01', 'aa') }])
  })

  it('remembers that a key is empty', async () => {
    const { node, store } = open()
    expect(await store.get(key('09', 'ff'))).toBeNull()
    expect(await store.get(key('09', 'ff'))).toBeNull()
    expect(node.log.length).toBe(1)
  })

  it('does not take a key the node left out for an empty one', async () => {
    const upstream = { send: async () => [{ block: '0xhash', changes: [] }] }
    const store = new Store(new Guard({ upstream }), '0xhash')
    await expect(store.get(key('01', 'aa'))).rejects.toThrow('left a key out')
    expect(store.kv.size).toBe(0)
  })

  it('knows that a key is empty when its whole prefix was loaded', async () => {
    const { node, store } = open()
    await store.loadPrefix(key('01', ''))
    const before = node.log.length
    expect(await store.get(key('01', 'ff'))).toBeNull()
    expect(node.log.length).toBe(before)
  })

  it('goes on to the next subnet when a walk leaves the part that was loaded', async () => {
    const { store } = open()
    await store.loadPrefix(key('01', ''))
    expect(await store.page(MAP, 1, key('01', 'bb'))).toEqual([key('02', 'aa')])
    expect(await store.page(key('01', ''), 1, key('01', 'bb'))).toEqual([])
  })

  it('walks a map the same way however much of it was loaded', async () => {
    const all = Object.keys(STATE).filter((k) => k.startsWith(MAP))
    for (const loaded of [[], ['01'], ['02'], ['03'], ['01', '02', '04'], ['']]) {
      const { store } = open()
      for (const sub of loaded) await store.loadPrefix(key(sub, ''))
      expect(await walk(store, MAP), `loaded: ${loaded}`).toEqual(all)
    }
  })

  it('fails when a snapshot lacks a key, for reads and for walks', async () => {
    const { store } = open(true)
    await expect(store.get(key('01', 'aa'))).rejects.toThrow('not in the snapshot')
    await expect(store.page(MAP, 1, MAP)).rejects.toThrow('not in the snapshot')
  })

  it('answers the same after a round trip through JSON, with no request', async () => {
    const { store } = open()
    await store.loadPrefix(key('01', ''))
    await store.loadKeys([key('09', 'ff')])
    const again = open(true).store.fromData(JSON.parse(JSON.stringify(store.toData())))
    expect(await again.get(key('01', 'bb'))).toBe('0x02')
    expect(await again.get(key('09', 'ff'))).toBeNull()
    expect(await again.page(MAP, 1, key('01', 'bb'))).toEqual([key('02', 'aa')])
    await expect(again.get(key('04', 'aa'))).rejects.toThrow('not in the snapshot')
  })
})

describe('changes on top', () => {
  const keys = async (l: Layer, prefix: string) => l.getKeysPaged(prefix, 100, prefix)

  it('shows new keys in order, hides deleted ones, and leaves the store alone', async () => {
    const { store } = open()
    const layer = new Layer(store).apply([
      [key('01', 'aa'), null],
      [key('01', 'b0'), '0x09'],
      [key('03', 'aa'), '0x0a'],
    ])
    expect(await keys(layer, MAP)).toEqual([
      key('01', 'b0'),
      key('01', 'bb'),
      key('02', 'aa'),
      key('03', 'aa'),
      key('04', 'aa'),
    ])
    expect(await layer.get(key('01', 'aa'))).toBe('Deleted')
    expect(await store.get(key('01', 'aa'))).toBe('0x01')
  })

  it('keeps its index right through delete, restore and overwrite', async () => {
    const layer = new Layer(open().store)
    const k = key('03', 'aa')
    const prefix = key('03', '')
    expect(await keys(layer, prefix)).toEqual([])
    for (const [value, expected] of [
      ['0x01', [k]],
      [null, []],
      ['0x02', [k]],
      ['0x03', [k]],
      ['Deleted', []],
    ] as const) {
      layer.apply([[k, value]])
      expect(await keys(layer, prefix)).toEqual(expected)
    }
  })

  it('keeps two branches apart', async () => {
    const base = new Layer(open().store, new Map([[key('03', 'aa'), '0x01']]))
    const branch = base.fork([[key('03', 'aa'), '0x02']])
    expect(await base.get(key('03', 'aa'))).toBe('0x01')
    expect(await branch.get(key('03', 'aa'))).toBe('0x02')
  })
})
