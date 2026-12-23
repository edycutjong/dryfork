import { fileURLToPath } from 'node:url'
import { Guard, NothingToMeasure, parseChange, whatIf } from '@dryfork/core'
import { expect, it, vi } from 'vitest'
import { readSnapshot } from '../src/snapshots.ts'

const distance = vi.hoisted(() => vi.fn((..._: any[]) => 6n))
// the chain itself cannot be made to divide in another way, so its answer is put 6 rao off here
vi.mock('../../core/src/pots.ts', async (original) => ({
  ...(await original<typeof import('../../core/src/pots.ts')>()),
  fillDistance: distance,
}))

it('a split is not answered when the chain’s next block divides otherwise than we did', async () => {
  const { manifest, snapshot } = await readSnapshot(
    fileURLToPath(new URL('../../snapshots/114/', import.meta.url)),
  )
  const { netuid, block } = manifest
  const guard = new Guard({ upstream: snapshot })
  const change = parseChange('--split miner=33,validator=rest')
  const refused = await whatIf({ netuid, block, guard, change, send: false }).catch((e) => e)
  expect(refused).toBeInstanceOf(NothingToMeasure)
  expect(refused.message).toContain('6 rao off')
  // it was asked about two different blocks and two different splits
  const [was, is, old, next] = distance.mock.calls[0]!
  expect(is.miner).not.toBe(was.miner)
  expect(is.miner * old.miner - was.miner * next.miner).toBeLessThan(old.miner * 5n)
  expect(next.miner).toBeLessThan(old.miner)
}, 300_000)
