import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Guard } from '../src/guard.ts'
import type { SnapshotManifest } from '../src/snapshot.ts'
import { openSnapshot } from '../src/snapshot.ts'
import { opening, realChange } from './recorded/cases.ts'

// The node's answers for these two were kept by scripts/record-cases.mjs, so they run with the network off.
const recorded = async (name: string): Promise<Guard> => {
  const at = (end: string) => new URL(`recorded/${name}.${end}`, import.meta.url)
  const manifest: SnapshotManifest = JSON.parse(readFileSync(at('json'), 'utf8'))
  return new Guard({ upstream: await openSnapshot(manifest, readFileSync(at('bin.gz'))) })
}

// they are in a clone, but not in the archive GitHub makes of the repository; in CI they may never be passed over
const lacking = !process.env.CI && !existsSync(new URL('recorded/real-change.bin.gz', import.meta.url))

describe.skipIf(lacking)('a real owner’s change, made again (row C1)', () => {
  it('equals mainnet, fails when the change step does nothing, and is what what-if itself would write', async () => {
    const { made, left, typed, runner } = await realChange(await recorded('real-change'))
    expect(made).toMatchObject({ verdict: 'equal', entries: 386, equal: 386 })
    expect(made.realChange.changedEntries).toBeGreaterThan(0)
    expect(made.realChange.text).toBe('--set epoch_consensus=null')
    expect(left.verdict).toBe('different')
    expect(left.misses.length).toBeGreaterThan(0)
    expect(new Map([...typed].sort())).toEqual(new Map([...runner].sort()))
  }, 180_000)
})

describe.skipIf(lacking)('weights on a subnet that hides them', () => {
  it('stay in place, although the validator’s own hidden weights were due to open in that block', async () => {
    const r = await opening(await recorded('opening'))
    expect(r.opened).toBeGreaterThan(0)
    expect(r.hidden).toBeGreaterThan(0)
    expect(r.changed).toBe(r.written)
    expect(r.unchanged).not.toBe(r.written)
    // without taking them out, the chain writes them over the row
    expect(r.careless).toBe(r.unchanged)
  }, 180_000)
})
