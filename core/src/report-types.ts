import type { Edit } from './calls.ts'
import type { ChangeKind } from './change.ts'
import type { Send } from './send.ts'

/** alpha, not rao */
export type Alpha = number
export interface Was<T = Alpha> {
  before: T
  after: T
}
/** A slot counts as moved when its pay changes by this many percent or more, and is worth reading about at all. */
export const MOVED_PERCENT = 1
export const MOVED_ALPHA = 0.001
/** The same for a pot that is not full: a tenth of the blocks pays a tenth of the alpha, and hides no more slots. */
export const movedFloor = (r: { tempo?: unknown; pot: { blocks: number; of: number } }): number =>
  r.tempo && r.pot.blocks < r.pot.of ? (MOVED_ALPHA * r.pot.blocks) / r.pot.of : MOVED_ALPHA
/** less than this is rounding, and no slot's gain or loss: as much as pay may be off from its pots */
export const DUST = 0.000001

/** A stored value of the chain on both sides; null where that side has no such value. */
export type SlotValues = Record<string, Was<number | boolean | null>>

export interface SlotReport {
  uid: number
  hotkey: string
  role: ('owner' | 'validator' | 'miner')[]
  before: Alpha
  after: Alpha
  /** null: paid nothing before */
  pct: number | null
  moved: boolean
  /** miner pay aimed at the owner's own slot: the chain burns or recycles it, so it is nobody's gain or loss */
  withheld: Was | null
  parts: { miner: Was; own: Was; root: Was; take: Was }
  values: SlotValues
  mech: { id: number; before: Alpha; after: Alpha; values: SlotValues }[]
}

export interface ControlCheck {
  /** compared with what mainnet stored for this very epoch; in tempo mode for the epoch the run starts after */
  checked: true
  entries: number
  equal: number
  moved: number
  movedEqual: number
  /** present when the block alone differed and was built again with its own transactions */
  transactions: { inBlock: number; applied: number; notApplied: string[]; differWithout: number } | null
  misses: { name: string; key: string }[]
  outsideResultSet: Record<string, number>
}

export type PotsReport = Record<'miner' | 'validator' | 'root' | 'owner' | 'gamma', Alpha>

export interface RealCases {
  source: 'C' | 'C20' | 'none'
  text: string
  cases: number
  equal: number
}

export interface Silent {
  validators: number
  stakePercent: number
}

/** Blocks mainnet never had: what stands behind such a run, and what it lacks. */
export interface TempoReport {
  /** the subnet's real epoch the run starts after; `control` is the check of that one */
  startedAfter: number
  /** true: we asked for the epoch before its time, on both sides */
  early: boolean
  /** validators that counted in that epoch and no longer do, on each side: nobody sends new weights on a fork */
  silent: { control: Silent; changed: Silent }
}

/** A report cannot be made without its pot, its edits and the check of its unchanged side: the type asks for them. */
export interface Report {
  version: 1
  kind: 'change' | 'upgrade'
  notForecast: string
  netuid: number
  /** written by the subnet's owner; cleaned of control characters, still not to be trusted as markup */
  subnetName: string
  epochBlock: number
  /** mainnet's block: the epoch's own, or in tempo mode the one the run starts after */
  blockHash: string
  mode: 'rewind' | 'tempo'
  tempo?: TempoReport
  epochMode: { control: 'yuma' | 'null'; changed: 'yuma' | 'null' }
  runtime: RuntimeReport
  upgradedTo?: RuntimeReport
  pot: {
    blocks: number
    of: number
    dividedAgain: boolean
    control: PotsReport
    changed: PotsReport
    /** percent, when the pots were divided again */
    split?: Record<string, Was>
  }
  /** what one more block adds to each empty pot */
  fill: { control: PotsReport; changed: PotsReport } | null
  change: {
    kind: ChangeKind | 'runtime'
    text: string
    moves: 'miners and validators' | 'validators only'
    /** who may send it on mainnet; null when it is not one call */
    sender: 'owner' | 'root' | null
    /** the value was in force already: sending it changes nothing */
    inForce?: boolean
    wrote: Edit[]
    realCase: RealCases
  }
  send: Send | null
  edits: Edit[]
  control: ControlCheck
  slots: SlotReport[]
  slotCount: number
  totals: {
    miners: Was
    withheld: Was
    validatorsOwn: Was
    root: Was
    take: Was
    outside: Was
    validators: Was
    owner: Was
    /** part of the subnet's output that reaches no pot: burned, recycled, given to other subnets, or root's part recycled */
    neverPaidPercent: number | null
  }
  next: string
  timing: { seconds: number; requests: number; throttled: number }
}

export interface RuntimeReport {
  spec: number
  sha256: string
  source: 'chain' | 'release' | 'file'
  migrations: 'run' | 'none' | 'skipped' | 'still running'
}
