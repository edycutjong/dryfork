import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import type { Cache, ChangeProof, ChangeRow, Guard, Proof, Steps } from '@dryfork/core'
import { Integrity, NodeUnavailable, proveChange, proveEpoch, Usage } from '@dryfork/core'

/** Each list was fixed, and its hash written down, before the first fork ran any of its rows. The third came a day later. */
const LISTS = {
  'proof-epochs-v1.json': '3f8232b4eedddfa4eed15cec83007573d0dfdcc79951b52ce9cee11f281a9761',
  'proof-changes-v1.json': 'daa98f706020a770e46845f0c5f1bbd1068b0999d45362cc7e7b5bed5c775e00',
  'proof-mechanisms-v1.json': 'c456f0c7dae38d9a98d046daa94a1e5732690c5831c0e92e64d6344829e51948',
} as const

export type ProofSet = 'C' | 'M' | 'R' | 'H' | 'J'
export const PROOF_SETS: readonly ProofSet[] = ['C', 'M', 'R', 'H', 'J']
export type ProofRow =
  | { id: string; set: 'C' | 'M'; row: ChangeRow }
  | { id: string; set: 'R' | 'H' | 'J'; row: { netuid: number; block: number; why: string } }

const read = (name: keyof typeof LISTS, folder: URL) => {
  const bytes = readFileSync(new URL(name, folder))
  const hash = createHash('sha256').update(bytes).digest('hex')
  if (hash !== LISTS[name]) throw new Integrity(`evidence/${name} was changed: its SHA-256 is ${hash}`)
  return JSON.parse(bytes.toString()).rows
}

/** all 141 rows: the 18 owner changes as C1 to C18, 6 changes of the split between mechanisms as M1 to M6, then the 117 epochs by number */
export const proofList = (folder: URL): ProofRow[] => [
  ...read('proof-changes-v1.json', folder).map((row: ChangeRow, i: number) => ({
    id: `C${i + 1}`,
    set: 'C',
    row,
  })),
  ...read('proof-mechanisms-v1.json', folder).map((row: ChangeRow, i: number) => ({
    id: `M${i + 1}`,
    set: 'M',
    row,
  })),
  ...read('proof-epochs-v1.json', folder).map((row: any) => ({ id: String(row.row), set: row.set, row })),
]

export function pickRows(list: ProofRow[], { row, set }: { row?: string; set?: string }): ProofRow[] {
  if (row !== undefined) {
    const found = list.find((r) => r.id === row.toUpperCase())
    if (!found) throw new Usage(`there is no row ${row}: they are C1 to C18, M1 to M6 and 1 to 117`)
    return [found]
  }
  const wanted = (set ?? '').toUpperCase()
  if (!PROOF_SETS.includes(wanted as ProofSet)) throw new Usage('--set takes C, M, R, H or J')
  return list.filter((r) => r.set === wanted)
}

/** One line of evidence/proof.jsonl. */
export interface ProofLine {
  version: 1
  row: string
  set: ProofSet
  netuid: number
  block: number
  blockHash?: string
  spec?: number
  epochMode?: 'yuma' | 'null'
  verdict: Proof['verdict'] | ChangeProof['verdict'] | 'could not run'
  why?: string
  entries?: number
  equal?: number
  moved?: number
  movedEqual?: number
  misses?: string[]
  transactions?: Proof['transactions'] | null
  outsideResultSet?: Record<string, number>
  namesNotInRuntime?: string[]
  alphaPaid?: number
  paySumOff?: Proof['paySumOff']
  realChange?: ChangeProof['realChange']
  slotsMoved?: number
  loadSeconds?: number
  seconds: number
  requests: number
  throttled: number
  startedAt: string
  dryfork: string
}

export interface RunOptions {
  guard: Guard
  cache?: Cache
  onStep?: Steps
  version: string
}

export async function runRow(r: ProofRow, o: RunOptions): Promise<ProofLine> {
  const { guard, version } = o
  // named one by one: whatever else the caller's object holds must not replace the row's own subnet and block
  const rest = { ...(o.cache && { cache: o.cache }), ...(o.onStep && { onStep: o.onStep }) }
  const started = Date.now()
  const [requests, throttled] = [guard.requests, guard.throttled]
  const base = {
    version: 1 as const,
    row: r.id,
    set: r.set,
    netuid: r.row.netuid,
    block: 'epoch' in r.row ? r.row.epoch : r.row.block,
  }
  const cost = () => ({
    seconds: (Date.now() - started) / 1000,
    requests: guard.requests - requests,
    throttled: guard.throttled - throttled,
    startedAt: new Date(started).toISOString(),
    dryfork: version,
  })
  try {
    if ('epoch' in r.row) {
      const p = await proveChange(r.row, { guard, ...rest })
      return {
        ...base,
        blockHash: p.blockHash,
        spec: p.spec,
        epochMode: p.epochMode,
        verdict: p.verdict,
        entries: p.entries,
        equal: p.equal,
        moved: p.moved,
        movedEqual: p.movedEqual,
        misses: p.misses.map((m) => m.name),
        transactions: p.transactions,
        outsideResultSet: p.outsideResultSet,
        namesNotInRuntime: p.absent,
        realChange: p.realChange,
        slotsMoved: p.slots.length,
        loadSeconds: p.loadSeconds,
        ...cost(),
      }
    }
    const p = await proveEpoch({ netuid: r.row.netuid, block: r.row.block, guard, ...rest })
    return {
      ...base,
      blockHash: p.mainnetHash,
      spec: p.spec,
      epochMode: p.epochMode,
      verdict: p.verdict,
      entries: p.entries,
      equal: p.equal,
      moved: p.moved,
      movedEqual: p.movedEqual,
      misses: p.differences.map((d) => d.name),
      transactions: p.transactions ?? null,
      outsideResultSet: p.wholeBlock.differing,
      namesNotInRuntime: p.absent,
      alphaPaid: p.alphaPaid,
      paySumOff: p.paySumOff,
      loadSeconds: p.loadSeconds,
      ...cost(),
    }
  } catch (e) {
    // the node being away says nothing about the row; everything else is a result, and it counts as not equal
    if (e instanceof NodeUnavailable) throw e
    return { ...base, verdict: 'could not run', why: (e as Error).message, ...cost() }
  }
}

export const isEqual = (l: ProofLine): boolean => !['different', 'could not run'].includes(l.verdict)

export const describeLine = (l: ProofLine): string =>
  `${l.row.padStart(4)}  subnet ${String(l.netuid).padStart(3)}  block ${l.block}  ${l.verdict}${
    l.entries === undefined ? '' : `: ${l.equal} of ${l.entries} values, ${l.movedEqual} of ${l.moved} moved`
  }${l.realChange ? `; ${l.realChange.text} changed ${l.realChange.changedEntries}` : ''}${l.why ? `: ${l.why}` : ''}  (${l.seconds.toFixed(0)} s)`

/** rows that already have a result in the file; one that could not run is tried again */
export const finished = (file: string): Map<string, ProofLine> => {
  if (!existsSync(file)) return new Map()
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  return new Map(
    lines
      .map((l) => JSON.parse(l) as ProofLine)
      .filter((l) => l.verdict !== 'could not run')
      .map((l) => [l.row, l]),
  )
}
export const append = (file: string, line: ProofLine) => appendFileSync(file, `${JSON.stringify(line)}\n`)
