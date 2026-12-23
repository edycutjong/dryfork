import type { Change } from './change.ts'
import cases from './real-cases.json' with { type: 'json' }
import type { RealCases } from './report-types.ts'

/** Real owner changes that were made again on a fork and compared with mainnet, by setting and new value. */
interface Counted {
  cases: number
  equal: number
}
const COUNTS: Record<string, Counted> = cases

const none = (what: string): RealCases => ({
  source: 'none',
  text: `No real case of this kind was checked: ${what}.`,
  cases: 0,
  equal: 0,
})

/**
 * What stands behind the changed side of a report. Only cases of the same setting count, for the consensus mode only the
 * same direction, and only those where the change made a difference.
 */
export function realCases(change: Change): RealCases {
  if (change.kind === 'silence') return none('a validator that goes quiet leaves no record of a decision')
  if (change.kind === 'stake') return none('stake moves all the time, so no single move was repeated')
  if (change.kind === 'weights') return none("these are your weights, not a validator's real ones")
  if (change.kind === 'split') {
    const c = COUNTS.split
    if (!c?.cases) return none('no recorded split change was repeated yet')
    return {
      source: 'C20',
      text: `${c.equal} of ${c.cases} real split changes on mainnet moved the pots as this rule says (arithmetic on mainnet's own numbers, not a fork run).`,
      ...c,
    }
  }
  const { name } = change.setting
  const id = name === 'epoch_consensus' ? `${name}=${change.value === 'Null' ? 'null' : 'yuma'}` : name
  const c = COUNTS[id]
  if (!c?.cases) return none(`no owner's change of ${id} that made a difference was repeated`)
  return {
    source: 'C',
    text: `${c.equal} of ${c.cases} real owner changes of ${id} came out equal to mainnet when repeated.`,
    ...c,
  }
}
