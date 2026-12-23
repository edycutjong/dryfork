import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Guard } from '../src/guard.ts'
import { losers, overLimit } from '../src/report.ts'
import { openSnapshot } from '../src/snapshot.ts'
import { AFTER, opening, realChange, twoBlocks } from './recorded/cases.ts'
import { add } from './recorded/extra.ts'
import { EPOCH, localBuild } from './recorded/local-build.ts'

// The node's answers for these were kept by scripts/record-cases.mjs, so they run with the network off.
const open = async (manifest: string, file: string) =>
  openSnapshot(
    JSON.parse(readFileSync(new URL(manifest, import.meta.url), 'utf8')),
    readFileSync(new URL(file, import.meta.url)),
  )
const kept = (name: string) => open(`recorded/${name}.json`, `recorded/${name}.bin.gz`)
const recorded = async (name: string): Promise<Guard> => {
  return new Guard({ upstream: await kept(name) })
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
  }, 600_000)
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
  }, 600_000)
})

describe.skipIf(lacking)('two new blocks after the last real epoch (--mode tempo)', () => {
  it('ask for the epoch on both sides, change one of them, and pay out what two blocks bring', async () => {
    const base = await open('../../snapshots/114/manifest.json', '../../snapshots/114/state.bin.gz')
    const { split, silence } = await twoBlocks(new Guard({ upstream: add(base, await kept('two-blocks')) }))
    for (const r of [split, silence]) {
      expect(r).toMatchObject({
        mode: 'tempo',
        epochBlock: AFTER + 2,
        tempo: { startedAfter: AFTER, early: true },
      })
      expect(r.pot).toMatchObject({ blocks: 2, of: 360, dividedAgain: false })
      expect(r.control).toMatchObject({ entries: 440, equal: 440 })
      const asked = r.edits.filter((x) => x.name.endsWith('PendingEpochAt') && x.branch === 'both')
      expect(asked).toHaveLength(1)
    }
    // the owner's call stands in the block of the last real epoch, so the first new block runs under it
    const clock = split.change.wrote.find((x) => x.name.endsWith('LastRateLimitedBlock'))!
    expect(clock.after).toBe(`0x${Buffer.from(new BigUint64Array([BigInt(AFTER)]).buffer).toString('hex')}`)
    // the chain filled both pots: miners get 41 parts where they got 71.5
    expect(split.totals.miners.after / split.totals.miners.before).toBeCloseTo(41 / 71.5, 6)
    expect(split.edits.some((x) => x.name.includes('PendingServerEmission'))).toBe(false)
    // two blocks pay 1/180 of a tempo, and the ten miners who lose are on the list all the same
    expect(losers(split)).toHaveLength(10)
    expect(overLimit(split, 10)).toHaveLength(10)
    expect(split.tempo!.silent.changed).toEqual(split.tempo!.silent.control)
    expect(silence.tempo!.silent.control.validators).toBe(0)
    expect(silence.tempo!.silent.changed.validators).toBe(1)
  }, 600_000)
})

describe.skipIf(lacking)(
  'a runtime build of one’s own (--wasm), on the v600 -> v601 pair of subnet 114',
  () => {
    it('gives what release v601 gives when the file is release v601, and the changed side runs that very file', async () => {
      const { release, local, manifest } = await localBuild(await recorded('local-build'))
      const results = ({ slots, fill, control, pot }: typeof release) => ({ slots, fill, control, pot })
      expect(release.epochBlock).toBe(EPOCH)
      expect(results(local)).toEqual(results(release))
      expect(local.control.equal).toBe(local.control.entries)
      expect([local.upgradedTo?.sha256, release.upgradedTo?.sha256]).toEqual([manifest, manifest])
      expect(local.upgradedTo).toMatchObject({ source: 'file', migrations: 'run', spec: 601 })
      expect(local.change.text).toContain('your build, not a release')
    }, 600_000)
  },
)
