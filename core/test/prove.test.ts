import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as engine from '../src/engine.ts'
import * as loader from '../src/loader.ts'
import { NoEpoch, proveEpoch } from '../src/prove.ts'
import type { Comparison } from '../src/results.ts'
import * as results from '../src/results.ts'

vi.mock('../src/engine.ts', async (real) => ({
  ...(await real<typeof engine>()),
  openFork: vi.fn(),
  mainnetBlock: vi.fn(),
  buildBlock: vi.fn(),
}))
vi.mock('../src/loader.ts', () => ({ loadNextBlock: vi.fn(), loadForTransactions: vi.fn(async () => {}) }))
vi.mock('../src/results.ts', () => ({ compareEpoch: vi.fn(), READ_NAMES: [] }))
vi.mock('../src/names.ts', () => ({ checkNames: () => [] }))
vi.mock('../src/pay.ts', () => ({
  readPay: async () => ({}),
  sumsOff: async () => null,
  epochMode: async () => 'yuma',
  totalPaid: () => 1,
}))

const same: Comparison = {
  netuid: 7,
  block: 100,
  entries: 10,
  equal: 10,
  moved: 4,
  movedEqual: 4,
  differences: [],
  absent: [],
  epochRan: true,
  wholeBlock: { keys: 20, equal: 20, differing: {} },
}
const off: Comparison = {
  ...same,
  equal: 9,
  differences: [{ name: 'Emission', key: '0x1', fork: '0x2', mainnet: '0x3' }],
}
const run = (more = {}) =>
  proveEpoch({ netuid: 7, block: 100, guard: { requests: 1, throttled: 0 } as any, ...more })

beforeEach(() => {
  vi.clearAllMocks()
  const method = { section: 'drand', method: 'writePulse' }
  vi.mocked(engine.openFork).mockResolvedValue({
    store: { kv: new Map() },
    registry: { createType: () => ({ method }) },
  } as any)
  vi.mocked(engine.mainnetBlock).mockResolvedValue({ hash: '0xmain', extrinsics: ['time', 'a', 'b'] } as any)
  vi.mocked(engine.buildBlock).mockImplementation(
    async (_f, _p, o) =>
      ({
        diff: new Map(),
        outcomes: (o?.transactions ?? []).map((t) => (t === 'a' ? '0x0000' : 'cannot run here')),
      }) as any,
  )
  vi.mocked(loader.loadNextBlock).mockResolvedValue({ live: [7], due: [7], revealing: [] })
})

describe('the verdict', () => {
  it('is "equal" when nothing differs, from one build without transactions', async () => {
    vi.mocked(results.compareEpoch).mockResolvedValue(same)
    const p = await run()
    expect(p.verdict).toBe('equal')
    expect(p.transactions).toBeUndefined()
    expect(engine.buildBlock).toHaveBeenCalledTimes(1)
  })

  it('is refused when the epoch was due but mainnet put it off', async () => {
    vi.mocked(results.compareEpoch).mockResolvedValue({ ...same, epochRan: false })
    await expect(run()).rejects.toThrow(NoEpoch)
  })

  it('is refused when no epoch was due', async () => {
    vi.mocked(loader.loadNextBlock).mockResolvedValue({ live: [7], due: [3], revealing: [] })
    await expect(run()).rejects.toThrow(NoEpoch)
    expect(engine.buildBlock).not.toHaveBeenCalled()
  })

  it("says when the block's transactions were needed, and which of them could not run", async () => {
    vi.mocked(results.compareEpoch).mockResolvedValueOnce(off).mockResolvedValueOnce(same)
    const p = await run()
    expect(p.verdict).toBe("equal with the block's transactions")
    expect(p.transactions).toEqual({
      inBlock: 2,
      applied: 1,
      notApplied: ['drand.writePulse: cannot run here'],
      differWithout: 1,
    })
  })

  it('is "different" when a value still differs with the transactions', async () => {
    vi.mocked(results.compareEpoch).mockResolvedValue(off)
    expect((await run()).verdict).toBe('different')
  })

  it('survives a cache that cannot be written', async () => {
    vi.mocked(results.compareEpoch).mockResolvedValue(same)
    const said: string[] = []
    const cache = { load: async () => false, save: () => Promise.reject(new Error('disk full')) }
    expect((await run({ cache, onStep: (t: string) => said.push(t) })).verdict).toBe('equal')
    expect(said.at(-1)).toContain('disk full')
  })
})
