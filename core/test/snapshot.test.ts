import { describe, expect, it } from 'vitest'
import { Guard } from '../src/guard.ts'
import { openSnapshot, pack, Snapshot, sealSnapshot, unpack, verifySnapshot } from '../src/snapshot.ts'
import { FakeNode } from './fake.ts'

const MAP = `0x${'ab'.repeat(32)}`
const HASH = `0x${'01'.repeat(32)}`
const CODE = '0x3a636f6465'
const key = (n: number) => `${MAP}${n.toString(16).padStart(4, '0')}`
const STATE: Record<string, string> = {
  [CODE]: '0x0061736d',
  ...Object.fromEntries([1, 2, 5, 9].map((n) => [key(n), `0x0${n}`])),
}
const read = (s: Snapshot, keys: string[]) => s.send('state_queryStorageAt', [keys, HASH])
const scan = (s: Snapshot, count: number, from = MAP) =>
  s.send('state_getKeysPaged', [MAP, count, from, HASH])

const recorded = async () => {
  const s = new Snapshot({ node: new FakeNode(STATE) })
  await read(s, [key(1), key(3), CODE])
  await scan(s, 2)
  return s
}
const facts = { netuid: 1, subnetName: '', block: 2, blockHash: HASH, spec: 601, head: 9, runs: [] }

describe('a snapshot', () => {
  it('gives back what was read, and known-empty keys as empty', async () => {
    const s = unpack(pack(await recorded()))
    expect((await read(s, [key(1), key(3)]))[0].changes).toEqual([
      [key(1), '0x01'],
      [key(3), null],
    ])
    expect(await scan(s, 2)).toEqual([key(1), key(2)])
    expect(await scan(s, 1, key(1))).toEqual([key(2)])
  })

  it('names a key it does not hold instead of calling it empty', async () => {
    const s = unpack(pack(await recorded()))
    await expect(read(s, [key(7)])).rejects.toThrow(key(7))
    // seen in a scan, value never read
    await expect(read(s, [key(2)])).rejects.toThrow(key(2))
    // the scan stopped at 2: whether something follows is unknown
    await expect(scan(s, 3)).rejects.toThrow('the keys after')
  })

  it('knows a gap inside a scanned stretch is empty', async () => {
    const s = new Snapshot({ node: new FakeNode(STATE) })
    await scan(s, 10)
    const alone = unpack(pack(s))
    expect((await read(alone, [key(4)]))[0].changes).toEqual([[key(4), null]])
    expect(await scan(alone, 100, key(5))).toEqual([key(9)])
  })

  it('learns nothing about a prefix from a cursor that is past all of it', async () => {
    const s = new Snapshot({ node: new FakeNode(STATE) })
    const past = `0x${'ff'.repeat(33)}`
    expect(await scan(s, 10, past)).toEqual([])
    await expect(read(unpack(pack(s)), [key(1)])).rejects.toThrow(key(1))
    // a cursor before the prefix asks for the same keys as none
    expect(await scan(s, 10, '0x00')).toEqual([1, 2, 5, 9].map(key))
  })

  it('does not call a key empty when the node left it out of its answer', async () => {
    const silent = new FakeNode(STATE)
    silent.send = async () => [{ block: HASH, changes: [] }]
    const s = new Snapshot({ node: silent })
    await expect(s.send('state_getStorage', [key(1), HASH])).rejects.toThrow(key(1))
  })

  it('reads what it lacks from the node, when there is one, and keeps it', async () => {
    const node = new FakeNode(STATE)
    const s = unpack(pack(await recorded())).over(node)
    expect((await read(s, [key(1), key(9)]))[0].changes).toEqual([
      [key(1), '0x01'],
      [key(9), '0x09'],
    ])
    await read(s, [key(9)])
    expect(node.log.filter((m) => m === 'state_queryStorageAt')).toHaveLength(1)
  })

  it('refuses a file with one changed bit', async () => {
    const { manifest, file } = await sealSnapshot(await recorded(), facts)
    await expect(openSnapshot(manifest, file)).resolves.toBeInstanceOf(Snapshot)
    const bad = file.slice()
    bad[bad.length >> 1]! ^= 1
    await expect(openSnapshot(manifest, bad)).rejects.toMatchObject({ name: 'Integrity' })
  })

  it('is verified against a node, value by value', async () => {
    const s = await recorded()
    const { manifest } = await sealSnapshot(s, facts)
    const honest = new Guard({ upstream: new FakeNode(STATE) })
    expect(await verifySnapshot(s, manifest, honest)).toMatchObject({ expected: 3, different: [] })
    const other = new Guard({ upstream: new FakeNode({ ...STATE, [key(1)]: '0xff' }) })
    expect((await verifySnapshot(s, manifest, other)).different).toEqual([key(1)])
  })
})
