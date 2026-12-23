import { hexToU8a, u8aToHex } from '@polkadot/util'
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
import { fetchRelease, liveSince, releasesBetween, sha256, versionAt } from './releases.ts'
import { nextStep } from './report.ts'
import type { Report } from './report-types.ts'
import type { WholeBlock } from './results.ts'
import { compareBlock, READ_NAMES } from './results.ts'
import { baseReport, codeHash, fillOfNextBlock, runEpoch } from './whatif.ts'

export interface PassedOver {
  from: number
  to: number
  skipped: string
}
export const isPassedOver = (r: Report | PassedOver): r is PassedOver => 'skipped' in r

/** a runtime of your own, not a release: there is no manifest to check it against */
export interface LocalBuild {
  code: Uint8Array
  /** the file it came from, shown in the report */
  name: string
}

export interface UpgradeOptions {
  netuid: number
  /** released versions to compare; leave out with `wasm` */
  from?: number
  to?: number
  /** your own build, put in place of the block's own runtime */
  wasm?: LocalBuild
  /** run a build whose version number is not higher than the chain's, knowing that no migration will run */
  noMigrations?: boolean
  /** with `wasm`: take the newest epoch at or before this block, not the newest of all */
  block?: number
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
  /** null: whatever runtime the block itself has */
  from: Release | null,
  to: Release | LocalBuild,
  head: number,
): Promise<Report | PassedOver> {
  const started = Date.now()
  const { netuid, guard, cache, onStep } = o
  const release = 'spec' in to ? to : null
  const live = release ? await liveSince(guard, release, head) : null
  const last = await lastEpoch(guard, netuid, live ?? head)
  if (from && release && (await versionAt(guard, last.block - 1)) !== from.spec)
    return {
      from: from.spec,
      to: release.spec,
      skipped: `subnet ${netuid} had no epoch while v${from.spec} was live`,
    }
  if (release) onStep?.(`v${release.spec} ${live ? `went live after block ${live}` : 'is not live yet'}`)
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep)
  const { f } = e
  try {
    const chain = await codeHash(f)
    if (from && chain !== from.sha256)
      throw new Integrity(`mainnet ran ${chain} as v${from.spec}, not the released ${from.sha256}`)
    const before = from?.spec ?? f.spec
    const next = await withRuntime(f, release ? release.code : u8aToHex((to as LocalBuild).code))
    if (release && next.spec !== release.spec)
      throw new Integrity(`release v${release.spec} calls itself ${next.spec}`)
    const higher = next.spec > before
    // what the changed side really holds, read back from its own state: a file that was passed over cannot pass
    const given = release ? release.sha256 : await sha256((to as LocalBuild).code)
    const runs = await codeHash(next)
    if (runs !== given) throw new Integrity(`the changed side holds runtime ${runs}, not ${given}`)
    if (!release) {
      if (!higher && !o.noMigrations)
        throw new Usage(
          `${(to as LocalBuild).name} calls itself version ${next.spec}, not higher than the chain's ${before}: the chain would skip its migrations. Raise spec_version, or pass --no-migrations to run it as it is`,
        )
      if (higher && o.noMigrations)
        throw new Usage(
          `${(to as LocalBuild).name} has a higher version, ${next.spec}: the chain runs its migrations whatever we say, so leave out --no-migrations`,
        )
    }
    checkNames(next, READ_NAMES)
    await loadNextBlock(next)
    const branches = new Branches(f)
    const a = await runEpoch(e, f, branches.control)
    const b = await runEpoch(e, next, next.layer)
    const theirs = release ? `v${next.spec}` : `your build (v${next.spec})`
    onStep?.(`ran the epoch of block ${last.block} under v${before} and ${theirs}`)
    const recorded = await recordedVersion(next, b.built.layer)
    if (higher && recorded !== next.spec)
      throw new Error(`the changed side recorded version ${recorded} after the block, not ${next.spec}`)
    const control = await checkControl(e, branches.control, a.built, onStep)
    onStep?.(`v${before} side: ${control.equal} of ${control.entries} values equal mainnet's`)
    await loadNextBlock(f, { layer: a.built.layer, block: last.block })
    const fill: { control: Pots; changed: Pots } = {
      control: await fillOfNextBlock(f, a.built, netuid),
      changed: await fillOfNextBlock(next, b.built, netuid),
    }
    const running = await migrationsRunning(next, b.built.layer)
    const report: Report = {
      ...(await baseReport({ e, a, b, branches, control, fill })),
      kind: 'upgrade',
      runtime: { spec: before, sha256: chain, source: from ? 'release' : 'chain', migrations: 'none' },
      upgradedTo: {
        spec: next.spec,
        sha256: runs,
        source: release ? 'release' : 'file',
        migrations: !higher ? 'skipped' : running.length ? 'still running' : 'run',
      },
      change: {
        kind: 'runtime',
        text: release
          ? `runtime v${before} -> v${next.spec}`
          : `runtime v${before} -> your build, not a release (v${next.spec})`,
        moves: 'miners and validators',
        sender: null,
        wrote: [],
        realCase: {
          source: 'none',
          text: release
            ? `Mainnet never ran this epoch under v${next.spec}, so only the v${before} side is checked.`
            : `Your build, not a release: there is no manifest to check it against, and only the v${before} side is checked.`,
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
  if (o.wasm) {
    if (o.from !== undefined || o.to !== undefined)
      throw new Usage("--wasm takes the place of --from and --to: the control runs the block's own runtime")
    const head = o.block ?? (await finalizedHead(guard)).number
    return [await comparePair({ ...o, guard }, null, o.wasm, head)]
  }
  if (o.from === undefined || o.to === undefined) throw new Usage('upgrade needs --from and --to, or --wasm')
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
