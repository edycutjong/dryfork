import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Proof } from '@dryfork/core'
import {
  describeProof,
  Guard,
  NoBlock,
  NodeUnavailable,
  NoEpoch,
  OfflineRead,
  RefusedUpstream,
  Store,
} from '@dryfork/core'
import { DiskCache } from '@dryfork/core/cache'
import { describe, expect, it, vi } from 'vitest'
import { exitCode, main } from '../src/main.ts'

const proof: Proof = {
  netuid: 114,
  block: 100,
  entries: 440,
  equal: 440,
  moved: 174,
  movedEqual: 174,
  differences: [],
  absent: [],
  epochRan: true,
  wholeBlock: { keys: 10, equal: 9, differing: { 'System.Events': 1 } },
  mainnetHash: '0xabc',
  forkedAt: 99,
  spec: 601,
  verdict: 'equal',
  epochMode: 'yuma',
  alphaPaid: 295,
  paySumOff: { miners: 0, validators: 0 },
  loadSeconds: 5,
  requests: 40,
  throttled: 0,
  seconds: 12.34,
}

describe('command line', () => {
  it.each([
    [['prove'], '--netuid needs a whole number'],
    [['prove', '--netuid', '1.5', '--block', '3'], '--netuid needs a whole number'],
    [['prove', '--netuid', '1', '--block', '-3'], 'block'],
    [['fly'], 'unknown command'],
    [['replay'], 'unknown command'],
    [['replay', '1.5'], 'replay needs a block number'],
    [['replay', '9780113', '--netuid', '114'], 'replay has no option --netuid'],
    [['prove', '--colour'], 'colour'],
    [['what-if', '--netuid', '1', '--silence', '0', '--mode', 'fast'], '--mode is rewind or tempo'],
    [['what-if', '--netuid', '1', '--silence', '0', '--blocks', '3'], '--blocks needs --mode tempo'],
    [['what-if', '--netuid', '114', '--silence', '0', '--mode', 'tempo', '--offline'], 'no snapshot holds'],
  ])('%j is a usage error', async (args, message) => {
    const e = await main(args).catch((x) => x)
    expect(e.message).toContain(message)
    expect(exitCode(e)).toBe(2)
  })

  it('gives each failure its own exit code', () => {
    const codes = [
      new NoBlock(),
      new NoEpoch(),
      new NodeUnavailable(),
      new RefusedUpstream(),
      new OfflineRead('x'),
      new Error(),
    ].map(exitCode)
    expect(codes).toEqual([2, 2, 3, 5, 6, 1])
  })

  it('offline, forks only just before the epoch its snapshot holds', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(main(['up', '--netuid', '114', '--offline', '--at', 'latest'])).rejects.toThrow(
        'use --at 9780112',
      )
    } finally {
      err.mockRestore()
    }
  }, 60_000)

  it('prints its version', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await main(['--version'])).toBe(0)
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\d+\.\d+\.\d+$/))
    log.mockRestore()
  })

  it('always shows counts beside a verdict, and names every value that differs', () => {
    expect(describeProof(proof)).toContain('440 of 440 values')
    const d = { name: 'Incentive', key: '0x01', fork: '0x02', mainnet: null }
    const text = describeProof({ ...proof, equal: 439, verdict: 'different', differences: [d] })
    expect(text).toContain('439 of 440')
    expect(text).toContain('differs: Incentive 0x01')
  })
})

describe('disk cache', () => {
  const store = () => new Store(new Guard({ offline: true }), '0xhash')

  it('returns what was read, runtime included, and refuses a damaged file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dryfork-'))
    const cache = new DiskCache(root)
    const first = store()
    first.kv.set('0x01', '0x02').set('0x03', null).set('0x3a636f6465', '0x0061736d')
    await cache.save(first)
    const second = store()
    expect(await cache.load(second)).toBe(true)
    expect([...second.kv].sort()).toEqual([...first.kv].sort())

    const [runtime] = readdirSync(join(root, 'runtime'))
    writeFileSync(join(root, 'runtime', runtime!), 'changed')
    const third = store()
    expect(await cache.load(third)).toBe(false)
    expect(third.kv.size).toBe(0)
  })
})
