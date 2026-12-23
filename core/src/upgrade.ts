import { hexToU8a } from '@polkadot/util'
import { Branches } from './apply.ts'
import type { Cache, Fork } from './engine.ts'
import { applied, buildBlock, mainnetBlock, openFork, stored, withRuntime } from './engine.ts'
import { finalizedHead, lastEpoch } from './epochs.ts'
import { Integrity, Usage } from './errors.ts'
import { Guard } from './guard.ts'
import { compactAt } from './keys.ts'
import type { Layer } from './layer.ts'
import { loadNextBlock } from './loader.ts'
import { checkNames } from './names.ts'
import type { Pots } from './pots.ts'
import type { Steps } from './prove.ts'
import { checkControl, openEpoch } from './prove.ts'
import type { CodeCache, Release } from './releases.ts'
import { fetchRelease, liveSince, releasesBetween, versionAt } from './releases.ts'
import { nextStep } from './report.ts'
import type { Report, RuntimeReport } from './report-types.ts'
import type { WholeBlock } from './results.ts'
import { compareBlock, READ_NAMES } from './results.ts'
import { baseReport, codeHash, fillOfNextBlock, runEpoch } from './whatif.ts'

export interface PassedOver {
  from: number
  to: number
  skipped: string
}
export const isPassedOver = (r: Report | PassedOver): r is PassedOver => 'skipped' in r

export interface UpgradeOptions {
  netuid: number
  from: number
  to: number
  guard?: Guard
  cache?: Cache
  codes?: CodeCache
  onStep?: Steps
  fetcher?: (url: string) => Promise<Response>
}

/** the version the chain wrote down when it last ran its migrations */
export async function recordedVersion(f: Fork, layer: Layer): Promise<number> {
  const raw = await stored(layer, f.entry('System.LastRuntimeUpgrade').key())
  return raw ? compactAt(hexToU8a(raw), 0)[1] : 0
}

/** a migration that takes several blocks keeps its place in an entry of its own while it runs */
async function migrationsRunning(f: Fork, layer: Layer): Promise<string[]> {
  const names = [...f.entries.values()].filter((e) => !e.parts.length && /Migration$/.test(e.name))
  const held = await Promise.all(names.map(async (e) => ((await stored(layer, e.key())) ? e.full : null)))
  return held.filter((n) => n !== null)
}

/**
 * Same state, two runtimes: run the subnet's last epoch under the older release, then the same epoch with the newer binary in
 * place. The new runtime runs its own migrations at the start of the block, as on the day of the upgrade.
 */
async function comparePair(
  o: UpgradeOptions & { guard: Guard },
  from: Release,
  to: Release,
  head: number,
): Promise<Report | PassedOver> {
  const started = Date.now()
  const { netuid, guard, cache, onStep } = o
  const live = await liveSince(guard, to, head)
  const last = await lastEpoch(guard, netuid, live ?? head)
  if ((await versionAt(guard, last.block - 1)) !== from.spec)
    return {
      from: from.spec,
      to: to.spec,
      skipped: `subnet ${netuid} had no epoch while v${from.spec} was live`,
    }
  onStep?.(`v${to.spec} ${live ? `went live after block ${live}` : 'is not live yet'}`)
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep)
  const { f } = e
  try {
    const chain = await codeHash(f)
    if (chain !== from.sha256)
      throw new Integrity(`mainnet ran ${chain} as v${from.spec}, not the released ${from.sha256}`)
    const next = await withRuntime(f, to.code)
    if (next.spec !== to.spec) throw new Integrity(`release v${to.spec} calls itself ${next.spec}`)
    checkNames(next, READ_NAMES)
    await loadNextBlock(next)
    const branches = new Branches(f)
    const a = await runEpoch(e, f, branches.control)
    const b = await runEpoch(e, next, next.layer)
    onStep?.(`ran the epoch of block ${last.block} under v${from.spec} and v${to.spec}`)
    const recorded = await recordedVersion(next, b.built.layer)
    if (recorded !== to.spec)
      throw new Error(`the changed side recorded version ${recorded} after the block, not ${to.spec}`)
    const control = await checkControl(e, branches.control, a.built, onStep)
    onStep?.(`v${from.spec} side: ${control.equal} of ${control.entries} values equal mainnet's`)
    await loadNextBlock(f, { layer: a.built.layer, block: last.block, netuids: [] })
    const fill: { control: Pots; changed: Pots } = {
      control: await fillOfNextBlock(f, a.built, netuid),
      changed: await fillOfNextBlock(next, b.built, netuid),
    }
    const running = await migrationsRunning(next, b.built.layer)
    const side = (r: Release, migrations: RuntimeReport['migrations']): RuntimeReport => ({
      spec: r.spec,
      sha256: r.sha256,
      source: 'release',
      migrations,
    })
    const report: Report = {
      ...(await baseReport({ e, a, b, branches, control, fill })),
      kind: 'upgrade',
      runtime: side(from, 'none'),
      upgradedTo: side(to, running.length ? 'still running' : 'run'),
      change: {
        kind: 'runtime',
        text: `runtime v${from.spec} -> v${to.spec}`,
        moves: 'miners and validators',
        sender: null,
        wrote: [],
        realCase: {
          source: 'none',
          text: `Mainnet never ran this epoch under v${to.spec}, so only the v${from.spec} side is checked.`,
          cases: 0,
          equal: 0,
        },
      },
      send: null,
      next: '',
      timing: {
        seconds: (Date.now() - started) / 1000,
        requests: guard.requests,
        throttled: guard.throttled,
      },
    }
    return { ...report, next: nextStep(report) }
  } finally {
    await cache
      ?.save(f.store)
      .catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`))
  }
}

/** Compare releases as neighbouring pairs, so that no migration is skipped and each pair has its own check. */
export async function upgrade(o: UpgradeOptions): Promise<(Report | PassedOver)[]> {
  const guard = o.guard ?? new Guard()
  const options = { ...(o.codes && { cache: o.codes }), ...(o.fetcher && { fetcher: o.fetcher }) }
  const versions = await releasesBetween(o.from, o.to, o.fetcher)
  const head = (await finalizedHead(guard)).number
  const out: (Report | PassedOver)[] = []
  let from = await fetchRelease(versions[0]!, options)
  for (const spec of versions.slice(1)) {
    const to = await fetchRelease(spec, options)
    out.push(await comparePair({ ...o, guard }, from, to, head))
    from = to
  }
  return out
}

export interface UpgradeBlock {
  spec: number
  sha256: string
  /** the first block the new runtime built on mainnet */
  block: number
  blockHash: string
  recorded: number
  wholeBlock: WholeBlock
  transactions: { inBlock: number; applied: number; outcomes: Record<string, number> }
}

/**
 * The day of the upgrade, again: put the released binary on mainnet's state, build the first block it ever built, with its
 * migrations and that block's own transactions, and compare every value written with mainnet's.
 */
export async function proveUpgradeBlock(
  spec: number,
  o: Pick<UpgradeOptions, 'guard' | 'cache' | 'codes' | 'onStep' | 'fetcher'> = {},
): Promise<UpgradeBlock> {
  const guard = o.guard ?? new Guard()
  const release = await fetchRelease(spec, {
    ...(o.codes && { cache: o.codes }),
    ...(o.fetcher && { fetcher: o.fetcher }),
  })
  const live = await liveSince(guard, release, (await finalizedHead(guard)).number)
  if (live === null) throw new Usage(`v${spec} is not live on mainnet yet`)
  o.onStep?.(`v${spec} went live after block ${live}`)
  const forked = await openFork({ block: live, guard, ...(o.cache && { cache: o.cache }) })
  const f = await withRuntime(forked, release.code)
  const real = await mainnetBlock(guard, live + 1)
  await loadNextBlock(f)
  o.onStep?.(`loaded ${f.store.kv.size} values`)
  const parent = { number: f.block, hash: f.hash, layer: f.layer }
  const built = await buildBlock(f, parent, { like: real, transactions: real.extrinsics.slice(1) })
  await o.cache?.save(f.store)
  const outcomes: Record<string, number> = {}
  built.outcomes.forEach((outcome, i) => {
    const { method } = f.registry.createType('Extrinsic', real.extrinsics[i + 1])
    const text = `${method.section}.${method.method}: ${applied(outcome) ? 'applied' : outcome}`
    outcomes[text] = (outcomes[text] ?? 0) + 1
  })
  return {
    spec,
    sha256: release.sha256,
    block: real.number,
    blockHash: real.hash,
    recorded: await recordedVersion(f, built.layer),
    wholeBlock: await compareBlock(f, built, real.hash),
    transactions: {
      inBlock: built.outcomes.length,
      applied: built.outcomes.filter(applied).length,
      outcomes,
    },
  }
}
