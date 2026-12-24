import type { Cache } from './engine.ts'
import { applied, buildBlock, mainnetBlock, openFork } from './engine.ts'
import { Guard } from './guard.ts'
import { loadForTransactions, loadNextBlock } from './loader.ts'
import type { Steps } from './prove.ts'
import { keeping } from './prove.ts'
import type { WholeBlock } from './results.ts'
import { compareBlock } from './results.ts'

/** One past block, built again from the block before it with its own transactions, against what mainnet stored. */
export interface Replay {
  block: number
  mainnetHash: string
  spec: number
  /** subnets whose epoch ran in this block */
  epochs: number[]
  transactions: { inBlock: number; applied: number; notApplied: string[] }
  /** every storage value the fork wrote, against the same key on mainnet after that block */
  wrote: WholeBlock
  seconds: number
  requests: number
  throttled: number
}

export async function replayBlock({
  block,
  guard = new Guard(),
  cache,
  onStep,
}: {
  block: number
  guard?: Guard
  cache?: Cache | undefined
  onStep?: Steps
}): Promise<Replay> {
  const started = Date.now()
  const f = await openFork({ block: block - 1, guard, ...(cache && { cache }) })
  onStep?.(`forked mainnet at block ${block - 1}, runtime ${f.spec}`)
  const { real, due, built } = await keeping(f, cache, onStep, async () => {
    const real = await mainnetBlock(guard, block)
    const { due } = await loadNextBlock(f)
    // the first one is the timestamp, which every block gets in any case
    const own = real.extrinsics.slice(1)
    await loadForTransactions(f, own)
    onStep?.(`loaded ${f.store.kv.size} values in ${guard.requests} requests`)
    const parent = { number: f.block, hash: f.hash, layer: f.layer }
    return { real, due, built: await buildBlock(f, parent, { like: real, transactions: own }) }
  })
  onStep?.(`built block ${block}: ${built.diff.size} values written`)
  const wrote = await compareBlock(f, built, real.hash)
  await cache
    ?.save(f.store)
    .catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`))
  return {
    block,
    mainnetHash: real.hash,
    spec: f.spec,
    epochs: due,
    transactions: {
      inBlock: built.outcomes.length,
      applied: built.outcomes.filter(applied).length,
      notApplied: built.outcomes.flatMap((outcome, i) => {
        if (applied(outcome)) return []
        const { method } = f.registry.createType('Extrinsic', real.extrinsics[i + 1])
        return [`${method.section}.${method.method}: ${outcome}`]
      }),
    },
    wrote,
    seconds: (Date.now() - started) / 1000,
    requests: guard.requests,
    throttled: guard.throttled,
  }
}

/** The counts first, then every kind of value that differs: a replay is evidence, not a verdict. */
export function describeReplay(r: Replay): string {
  const { inBlock, applied: ran, notApplied } = r.transactions
  const kinds = new Map<string, number>()
  for (const n of notApplied) kinds.set(n, (kinds.get(n) ?? 0) + 1)
  return [
    `Block ${r.block}, built again under runtime ${r.spec} with its own transactions`,
    `  equal        ${r.wrote.equal} of the ${r.wrote.keys} values the fork wrote are the same bytes on mainnet`,
    ...Object.entries(r.wrote.differing).map(([name, k]) => `    differs: ${name}${k > 1 ? ` (${k})` : ''}`),
    `  transactions ${ran} of ${inBlock} applied`,
    ...[...kinds].map(([name, k]) => `    not applied: ${name}${k > 1 ? ` (${k})` : ''}`),
    `  epochs       ${r.epochs.length ? `of subnet ${r.epochs.join(' and ')}` : 'none in this block'}`,
    `  mainnet      ${r.mainnetHash}`,
    `  took         ${r.seconds.toFixed(1)} s, ${r.requests} read requests, ${r.throttled} throttled`,
  ].join('\n')
}
