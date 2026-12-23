import { fileURLToPath } from 'node:url'
import { Guard, NothingToMeasure, parseChange, whatIf } from '@dryfork/core'
import { expect, it, vi } from 'vitest'
import { readSnapshot } from '../src/snapshots.ts'

// the chain itself cannot be made to divide in another way, so its answer is put 6 rao off here
vi.mock('../../core/src/pots.ts', async (original) => ({
  ...(await original<typeof import('../../core/src/pots.ts')>()),
  fillDistance: () => 6n,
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
}, 120_000)
