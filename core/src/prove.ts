import type { Cache, Fork, MainnetBlock } from './engine.ts'
import { applied, buildBlock, mainnetBlock, openFork } from './engine.ts'
import { Guard } from './guard.ts'
import { loadNextBlock } from './loader.ts'
import type { Comparison } from './results.ts'
import { compareEpoch } from './results.ts'

export interface Proof extends Comparison {
  mainnetHash: string
  forkedAt: number
  spec: number
  verdict: 'equal' | "equal with the block's transactions" | 'different'
  /** present when the epoch alone differed and the block was built again with its transactions */
  transactions?: { inBlock: number; applied: number; notApplied: string[]; differentWithout: number }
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
  onStep?: (text: string) => void
}

/** The subnet's epoch did not run in that block, so there is nothing to compare. */
export class NoEpoch extends Error {
  override name = 'NoEpoch'
}

const describe = (f: Fork, real: MainnetBlock, outcomes: string[]): string[] =>
  outcomes.flatMap((outcome, i) => {
    if (applied(outcome)) return []
    const { method } = f.registry.createType('Extrinsic', real.extrinsics[i + 1])
    return [`${method.section}.${method.method}: ${outcome}`]
  })

/**
 * Fork the block before a past epoch, let the runtime build the epoch's block, and compare what it wrote for this
 * subnet with what mainnet stored. If a value differs, the block's own transactions may be the reason:
 * build it again with them and say so in the verdict.
 */
export async function proveEpoch({
  netuid,
  block,
  guard = new Guard(),
  cache,
  onStep,
}: ProveOptions): Promise<Proof> {
  const started = Date.now()
  const f = await openFork({ block: block - 1, guard, cache })
  onStep?.(`forked mainnet at block ${block - 1}, runtime ${f.spec}`)
  const real = await mainnetBlock(guard, block)
  const { due } = await loadNextBlock(f)
  const none = () => new NoEpoch(`subnet ${netuid} had no epoch in block ${block}`)
  if (!due.includes(netuid)) throw none()
  onStep?.(`loaded ${f.store.kv.size} values in ${guard.requests} requests`)
  const parent = { number: f.block, hash: f.hash, layer: f.layer }
  let built = await buildBlock(f, parent, { like: real })
  onStep?.(`built block ${block}: ${built.diff.size} values written`)
  let result = await compareEpoch(f, netuid, built, real.hash)
  // being due is not enough: a block runs two epochs at most and puts the others off
  if (!result.epochRan) throw none()
  let transactions: Proof['transactions']
  if (result.differences.length) {
    const without = result.differences.length
    onStep?.(`${without} differ; building it again with the block's transactions`)
    built = await buildBlock(f, parent, { like: real, transactions: real.extrinsics.slice(1) })
    result = await compareEpoch(f, netuid, built, real.hash)
    transactions = {
      inBlock: built.outcomes.length,
      applied: built.outcomes.filter(applied).length,
      notApplied: describe(f, real, built.outcomes),
      differentWithout: without,
    }
  }
  await cache?.save(f.store).catch((e) => onStep?.(`could not keep the state for next time: ${e.message}`))
  const equal = result.differences.length === 0
  return {
    ...result,
    mainnetHash: real.hash,
    forkedAt: f.block,
    spec: f.spec,
    verdict: equal ? (transactions ? "equal with the block's transactions" : 'equal') : 'different',
    ...(transactions && { transactions }),
    requests: guard.requests,
    throttled: guard.throttled,
    seconds: (Date.now() - started) / 1000,
  }
}
