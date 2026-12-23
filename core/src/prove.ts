import type { Built, Cache, Fork, MainnetBlock } from './engine.ts'
import { applied, buildBlock, mainnetBlock, openFork } from './engine.ts'
import { Guard, OfflineRead } from './guard.ts'
import type { Layer } from './layer.ts'
import { loadForTransactions, loadNextBlock } from './loader.ts'
import { checkNames } from './names.ts'
import { epochMode, readPay, sumsOff, totalPaid } from './pay.ts'
import type { ControlCheck } from './report-types.ts'
import type { Comparison } from './results.ts'
import { compareEpoch, READ_NAMES } from './results.ts'

export type Steps = (text: string) => void

export interface EpochFork {
  f: Fork
  real: MainnetBlock
  netuid: number
  /** names this runtime is too old to have */
  absent: string[]
}

/** Fork the block before one epoch of a subnet and load what that epoch reads. */
export async function openEpoch(
  { netuid, block, guard, cache }: { netuid: number; block: number; guard: Guard; cache?: Cache | undefined },
  onStep?: Steps,
): Promise<EpochFork> {
  const f = await openFork({ block: block - 1, guard, ...(cache && { cache }) })
  const absent = checkNames(f, READ_NAMES)
  onStep?.(`forked mainnet at block ${block - 1}, runtime ${f.spec}`)
  const { real, due } = await keeping(f, cache, onStep, async () => ({
    real: await mainnetBlock(guard, block),
    due: (await loadNextBlock(f)).due,
  }))
  if (!due.includes(netuid)) throw new NoEpoch(`subnet ${netuid} had no epoch in block ${block}`)
  onStep?.(`loaded ${f.store.kv.size} values in ${guard.requests} requests`)
  return { f, real, netuid, absent }
}

/** If the work breaks off, for example because the node went away, what was read so far is kept: the next try goes on from there. */
export async function keeping<T>(
  f: Fork,
  cache: Cache | undefined,
  onStep: Steps | undefined,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work()
  } catch (e) {
    await cache?.save(f.store).catch(() => {})
    if (cache) onStep?.(`stopped; ${f.store.kv.size} values are kept for the next try`)
    throw e
  }
}

export interface Checked extends ControlCheck {
  comparison: Comparison
  /** the block built without transactions; the same object unless it was built again */
  alone: Comparison
}

/**
 * Compare the unchanged block with mainnet. If a value differs, the block's own transactions may be the reason, so it is
 * built once more with them. That second block answers this question only: gain and loss never use it.
 */
export async function checkControl(
  e: EpochFork,
  start: Layer,
  built: Built,
  onStep?: Steps,
  { replay = true } = {},
): Promise<Checked> {
  const { f, real, netuid } = e
  const alone = await compareEpoch(f, netuid, built, real.hash)
  let comparison = alone
  if (!comparison.epochRan) throw new NoEpoch(`subnet ${netuid} had no epoch in block ${real.number}`)
  const without = comparison.differences.length
  let transactions: ControlCheck['transactions'] = null
  if (without && replay) {
    onStep?.(`${without} values differ from mainnet; building the block again with its own transactions`)
    const parent = { number: f.block, hash: f.hash, layer: start }
    const own = real.extrinsics.slice(1)
    // a snapshot holds what was read when it was made, and not everything we would load ahead
    await loadForTransactions(f, own).catch((e) => {
      if (!(e instanceof OfflineRead)) throw e
    })
    const again = await buildBlock(f, parent, { like: real, transactions: own })
    comparison = await compareEpoch(f, netuid, again, real.hash)
    transactions = {
      inBlock: again.outcomes.length,
      applied: again.outcomes.filter(applied).length,
      notApplied: again.outcomes.flatMap((outcome, i) => {
        if (applied(outcome)) return []
        const { method } = f.registry.createType('Extrinsic', real.extrinsics[i + 1])
        return [`${method.section}.${method.method}: ${outcome}`]
      }),
      differWithout: without,
    }
  }
  return {
    comparison,
    alone,
    checked: true,
    entries: comparison.entries,
    equal: comparison.equal,
    moved: comparison.moved,
    movedEqual: comparison.movedEqual,
    transactions,
    misses: comparison.differences.map((d) => ({ name: d.name, key: d.key })),
    outsideResultSet: comparison.wholeBlock.differing,
  }
}

export interface Proof extends Comparison {
  mainnetHash: string
  forkedAt: number
  spec: number
  epochMode: 'yuma' | 'null'
  verdict: 'equal' | "equal with the block's transactions" | 'different'
  /** present when the epoch alone differed and the block was built again with its transactions */
  transactions?: NonNullable<ControlCheck['transactions']>
  /** alpha this epoch paid out, and how far its parts are from the pots they came from */
  alphaPaid: number
  paySumOff: { miners: number; validators: number } | null
  loadSeconds: number
  requests: number
  throttled: number
  seconds: number
}

export interface ProveOptions {
  netuid: number
  /** the block the epoch ran in */
  block: number
  guard?: Guard
  cache?: Cache
  onStep?: Steps
}

/** The subnet's epoch did not run in that block, so there is nothing to compare. */
export class NoEpoch extends Error {
  override name = 'NoEpoch'
}

/**
 * Fork the block before a past epoch, let the runtime build the epoch's block, and compare what it wrote for this
 * subnet with what mainnet stored.
 */
export async function proveEpoch(o: ProveOptions): Promise<Proof> {
  const started = Date.now()
  const { netuid, block, guard = new Guard(), cache, onStep } = o
  const e = await openEpoch({ netuid, block, guard, cache }, onStep)
  const { f } = e
  const loadSeconds = (Date.now() - started) / 1000
  const { built, control } = await keeping(f, cache, onStep, async () => {
    const built = await buildBlock(f, { number: f.block, hash: f.hash, layer: f.layer }, { like: e.real })
    onStep?.(`built block ${block}: ${built.diff.size} values written`)
    return { built, control: await checkControl(e, f.layer, built, onStep) }
  })
  const pay = await readPay(f, netuid, f.layer, built.layer)
  const paySumOff = await sumsOff(f, netuid, f.layer, built.layer, pay)
  await cache
    ?.save(f.store)
    .catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`))
  const { transactions, comparison } = control
  const equal = comparison.differences.length === 0
  return {
    ...comparison,
    mainnetHash: e.real.hash,
    forkedAt: f.block,
    spec: f.spec,
    epochMode: await epochMode(f, f.layer, netuid),
    verdict: equal ? (transactions ? "equal with the block's transactions" : 'equal') : 'different',
    ...(transactions && { transactions }),
    alphaPaid: totalPaid(pay),
    paySumOff,
    loadSeconds,
    requests: guard.requests,
    throttled: guard.throttled,
    seconds: (Date.now() - started) / 1000,
  }
}
