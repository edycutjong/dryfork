import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { Guard } from '../src/guard.ts'
import { describeReplay, replayBlock } from '../src/replay.ts'
import { openSnapshot } from '../src/snapshot.ts'
import { FakeNode } from './fake.ts'

const at = (file: string) => readFileSync(new URL(`../../snapshots/114/${file}`, import.meta.url))

it('builds a past block again and counts every value it wrote against mainnet', async () => {
  const manifest = JSON.parse(at('manifest.json').toString())
  const snapshot = await openSnapshot(manifest, at('state.bin.gz'))
  // what the snapshot lacks is empty here: accounts of strangers who sent something in this block
  const r = await replayBlock({
    block: manifest.block,
    guard: new Guard({
      upstream: snapshot.over(new FakeNode()),
    }),
  })
  expect(r.epochs).toContain(114)
  const differing = Object.values(r.wrote.differing).reduce((a, b) => a + b, 0)
  expect(r.wrote.equal + differing).toBe(r.wrote.keys)
  // what the epoch itself wrote is mainnet's, whatever the strangers' transactions came to
  for (const name of ['Incentive', 'Dividends', 'ValidatorTrust', 'Bonds', 'Emission'])
    expect(r.wrote.differing).not.toHaveProperty(`SubtensorModule.${name}`)
  const { inBlock, applied, notApplied } = r.transactions
  expect(applied + notApplied.length).toBe(inBlock)
  expect(describeReplay(r)).toMatch(/drand\.writePulse: cannot run here.* \(4\)/)
}, 300_000)
