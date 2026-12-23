import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

/** What each row asked the engine for. The engine itself has its own tests; these are about asking for the right epoch. */
const asked = vi.hoisted(() => [] as { netuid: number; block: number }[])
vi.mock('@dryfork/core', async (original) => ({
  ...(await original<typeof import('@dryfork/core')>()),
  proveEpoch: async ({ netuid, block }: { netuid: number; block: number }) => {
    asked.push({ netuid, block })
    return {
      verdict: 'equal',
      entries: 1,
      equal: 1,
      moved: 1,
      movedEqual: 1,
      differences: [],
      absent: [],
      wholeBlock: { differing: {} },
    }
  },
}))
const { main } = await import('../src/main.ts')

const list: { row: number; set: string; netuid: number; block: number }[] = JSON.parse(
  readFileSync(new URL('../../evidence/proof-epochs-v1.json', import.meta.url), 'utf8'),
).rows
const epoch = ({ netuid, block }: { netuid: number; block: number }) => ({ netuid, block })

afterEach(() => {
  asked.length = 0
  vi.restoreAllMocks()
})

it.each(['J', 'R', 'H'])('prove --set %s runs every row on its own subnet and block', async (set) => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const out = join(mkdtempSync(join(tmpdir(), 'dryfork-')), 'proof.jsonl')
  expect(await main(['prove', '--set', set, '--out', out, '--no-cache'])).toBe(0)

  const wanted = list.filter((r) => r.set === set).map(epoch)
  expect(wanted.length).toBeGreaterThan(0)
  expect(asked).toEqual(wanted)
  const lines = readFileSync(out, 'utf8').trim().split('\n')
  expect(lines.map((l) => epoch(JSON.parse(l)))).toEqual(wanted)
})

it('prove --row runs that one row', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const row = list.at(-1)!
  expect(await main(['prove', '--row', String(row.row), '--no-cache'])).toBe(0)
  expect(asked).toEqual([epoch(row)])
})
