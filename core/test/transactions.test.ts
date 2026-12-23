import { readFileSync } from 'node:fs'
import { hexToU8a } from '@polkadot/util'
import { expect, it } from 'vitest'
import { impersonate } from '../src/calls.ts'
import { applied, buildBlock, openFork, stored } from '../src/engine.ts'
import { Guard } from '../src/guard.ts'
import { u16le } from '../src/keys.ts'
import { loadForTransactions, loadNextBlock } from '../src/loader.ts'
import { openSnapshot } from '../src/snapshot.ts'
import { FakeNode } from './fake.ts'

const at = (file: string) => readFileSync(new URL(`../../snapshots/114/${file}`, import.meta.url))

it('a block’s transactions find what they read already loaded, and come out the same', async () => {
  const manifest = JSON.parse(at('manifest.json').toString())
  const snapshot = await openSnapshot(manifest, at('state.bin.gz'))
  const run = async (ahead: boolean) => {
    // what the snapshot lacks is empty here: a stranger's account
    const guard = new Guard({ upstream: snapshot.over(new FakeNode()) })
    const f = await openFork({ block: manifest.block - 1, guard })
    await loadNextBlock(f)
    const hotkey = (await stored(f.layer, f.entry('Keys').key(u16le(114), u16le(5))))!
    const owner = (await stored(f.layer, f.entry('SubnetOwner').key(u16le(114))))!
    const { tx } = await f.base.meta
    const call = tx.utility!.batch!([tx.subtensorModule!.addStake!(hotkey, 114, '1000000000')])
    const own = [await impersonate(f, f.layer, owner, call)]
    if (ahead) await loadForTransactions(f, own)
    const before = f.store.misses.length
    const start = { number: f.block, hash: f.hash, layer: f.layer }
    const { outcomes, diff } = await buildBlock(f, start, { transactions: own })
    const misses = f.store.misses.slice(before).map(({ key }) => key)
    const ofOwner = [...f.entries.values()]
      .filter((e) => e.parts.join() === 'acct')
      .map((e) => e.key(hexToU8a(owner)))
    return { ok: outcomes.map(applied), diff, misses, about: misses.filter((k) => ofOwner.includes(k)) }
  }
  const [slow, fast] = [await run(false), await run(true)]
  expect(slow.ok).toEqual([true])
  expect(fast.ok).toEqual([true])
  expect(new Map([...fast.diff].sort())).toEqual(new Map([...slow.diff].sort()))
  // one by one they would be a request each
  expect(slow.about.length).toBeGreaterThan(5)
  expect(fast.about).toEqual([])
  expect(fast.misses.length).toBeLessThan(slow.misses.length)
}, 300_000)
