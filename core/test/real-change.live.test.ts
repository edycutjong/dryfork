import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { applyChange, Branches } from '../src/apply.ts'
import { DiskCache } from '../src/cache.ts'
import { parseChange } from '../src/change.ts'
import type { Fork } from '../src/engine.ts'
import { Guard } from '../src/guard.ts'
import type { Layer } from '../src/layer.ts'
import { proveChange } from '../src/real-change.ts'

// reads mainnet: DRYFORK_LIVE=1 npx vitest run core/test/real-change.live.test.ts
const { rows } = JSON.parse(
  readFileSync(new URL('../../evidence/proof-changes-v1.json', import.meta.url), 'utf8'),
)
const options = () => ({ guard: new Guard(), cache: new DiskCache() })

describe.skipIf(!process.env.DRYFORK_LIVE)('a real owner’s change, made again (row C1)', () => {
  it('fails when the change step does nothing', async () => {
    const r = await proveChange(rows[0], { ...options(), change: async () => {} })
    expect(r.verdict).toBe('different')
    expect(r.misses.length).toBeGreaterThan(0)
  }, 600_000)

  it('equals mainnet, and what-if’s own path writes the same bytes on the same state', async () => {
    let seen: { f: Fork; start: Layer; changed: Layer } | undefined
    const r = await proveChange(rows[0], {
      ...options(),
      change: async (b, netuid, change) => {
        await applyChange(b, netuid, change)
        seen = { f: b.f, start: b.control, changed: b.changed }
      },
    })
    expect(r).toMatchObject({ verdict: 'equal', entries: 386, equal: 386 })
    expect(r.realChange.changedEntries).toBeGreaterThan(0)
    const typed = new Branches(seen!.f, seen!.start)
    await applyChange(typed, rows[0].netuid, parseChange('--set epoch_consensus=null'))
    expect(r.realChange.text).toBe('--set epoch_consensus=null')
    expect(new Map([...typed.changed.changes].sort())).toEqual(new Map([...seen!.changed.changes].sort()))
  }, 600_000)
})
