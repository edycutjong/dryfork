import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { Steps } from '@dryfork/core'
import {
  addRuntime,
  ChainRefused,
  finalizedHead,
  Guard,
  lastEpoch,
  NothingToMeasure,
  offeredChanges,
  openEpoch,
  openFork,
  openSnapshot,
  otherChanges,
  parseChange,
  proveEpoch,
  RUNTIME_CODE,
  Snapshot,
  type SnapshotManifest,
  sealSnapshot,
  sendableFrom,
  subnetName,
  Usage,
  whatIf,
} from '@dryfork/core'
import { address, devKey } from './dev-wallet.ts'
import type { AsResult } from './local-node.ts'
import { startNode } from './local-node.ts'
import { control } from './run.ts'

export async function readSnapshot(
  folder: string,
): Promise<{ manifest: SnapshotManifest; snapshot: Snapshot }> {
  if (!existsSync(join(folder, 'manifest.json'))) throw new Usage(`there is no snapshot in ${folder}`)
  const manifest: SnapshotManifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'))
  const snapshot = await openSnapshot(manifest, await readFile(join(folder, 'state.bin.gz')))
  const runtime = join(folder, RUNTIME_FILE)
  if (existsSync(runtime)) {
    await addRuntime(manifest, snapshot, gunzipSync(await readFile(runtime)))
    // the page's files are trimmed: what they lack is unknown, and a question that needs it is refused
    snapshot.partial = true
  }
  return { manifest, snapshot }
}

const RUNTIME_FILE = 'runtime.wasm.gz'
/** subnets whose state the page serves: small files that hold what the page's own questions read */
export const SERVED_SUBNETS = [114, 44, 80, 13, 107, 64, 51, 8, 4, 1]
const SERVED: Record<number, string> = Object.fromEntries(
  SERVED_SUBNETS.map((n) => [n, `https://dryfork.edycu.dev/data/${n}`]),
)
export const servedAt = (netuid: number): string | undefined => SERVED[netuid]
/** where `snapshot pull` keeps a subnet's state: the package's own folder may not be writable */
export const pulledTo = (netuid: number): string =>
  join(process.env.DRYFORK_SNAPSHOTS ?? join(homedir(), '.cache', 'dryfork', 'snapshots'), String(netuid))

const CONTROL = 'unchanged'
const NODE = 'local node'
const SENDING = 'sending five blocks before the epoch'
/** Run the unchanged epoch or one change, and say in one line what came out. */
export async function runOne(text: string, netuid: number, block: number, guard: Guard) {
  const shared = { netuid, block, guard }
  if (text === CONTROL) {
    const p = await proveEpoch(shared)
    return `${p.verdict}: ${p.equal} of ${p.entries} values, ${p.movedEqual} of ${p.moved} moved`
  }
  if (text === SENDING) {
    // the owner may not act in the last blocks before an epoch, so here the answer is the epoch's own block
    const f = await openFork({ block: block - 5, guard })
    const said = await Promise.all(
      ['--split miner=33,validator=rest', '--set activity_cutoff_factor=1000'].map((c) =>
        sendableFrom(guard, f, netuid, parseChange(c), block - 5),
      ),
    )
    return said.map((s) => `${s?.status} ${s?.fromBlock}, then ${s?.wait}`).join('; ')
  }
  if (text === NODE) {
    const node = await startNode({ guard, netuid, block: block - 1 })
    try {
      const owner = await control<{ account: string }>(node, 'dryfork_delegate', { role: 'owner' })
      await control(node, 'dryfork_delegate', { role: 'validator' })
      const said: string[] = []
      // the epoch's block and a few more, which run the epochs of other subnets
      for (const from of ['owner', address((await devKey('Bob')).publicKey), 'owner', 'owner']) {
        const call = 'adminUtils.sudoSetBondsPenalty'
        const r = await control<AsResult>(node, 'dryfork_as', { from, call, args: [netuid, 1] })
        said.push(`${r.block} ${r.error ?? 'accepted'}`)
      }
      return `owner ${owner.account}; ${said.join(', ')}`
    } finally {
      await node.close()
    }
  }
  try {
    const r = await whatIf({ ...shared, change: parseChange(text) })
    const moved = r.slots.filter((s) => s.moved)
    const down = moved.filter((s) => s.after < s.before).length
    return `control ${r.control.equal} of ${r.control.entries}; ${down} slots lose, ${moved.length - down} gain; paid ${r.slots.reduce((n, s) => n + s.after, 0).toFixed(6)} alpha after the change; ${r.send ? `send: ${r.send.status}` : 'not a call'}`
  } catch (e) {
    if (e instanceof ChainRefused || e instanceof NothingToMeasure) return `${e.name}: ${e.message}`
    throw e
  }
}

export interface BuildOptions {
  netuid: number
  block?: number | undefined
  folder: string
  guard: Guard
  /** also keep what the local node reads in its first blocks */
  localNode?: boolean | undefined
  onStep: Steps
}

/**
 * Run the epoch and every change on offer while keeping each answer of the node, write the file, and run all of it again
 * from the file with no network. It reads the node and not our cache: pages of keys are kept as the node cut them. A snapshot that gives another answer, or lacks a key, is not written.
 */
export async function buildSnapshot({ netuid, folder, guard: node, onStep, ...o }: BuildOptions) {
  const recorder = new Snapshot({ node })
  const guard = new Guard({ upstream: recorder })
  const { block } = await lastEpoch(guard, netuid, o.block)
  if (o.block !== undefined && block !== o.block)
    throw new Usage(`subnet ${netuid} had no epoch in block ${o.block}; the one before it ran in ${block}`)
  const e = await openEpoch({ netuid, block, guard }, onStep)
  const name = await subnetName(e.f, netuid)
  const runs: SnapshotManifest['runs'] = []
  for (const text of [
    CONTROL,
    ...(await offeredChanges(e)),
    ...(await otherChanges(e)),
    ...(o.localNode ? [SENDING, NODE] : []),
  ]) {
    const result = await runOne(text, netuid, block, guard)
    onStep(`${text}: ${result}`)
    runs.push({ text, result })
  }
  const { manifest, file } = await sealSnapshot(recorder, {
    netuid,
    subnetName: name,
    block,
    blockHash: e.real.hash,
    spec: e.f.spec,
    head: (await finalizedHead(guard)).number,
    runs,
  })
  const wrong = await runOffline(manifest, await openSnapshot(manifest, file), onStep)
  if (wrong.length) throw new Error(`the snapshot answers otherwise than the chain: ${wrong.join('; ')}`)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'state.bin.gz'), file)
  await writeFile(join(folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

/** Every run of the manifest again, from the file alone; returns those that came out differently. */
export async function runOffline(m: SnapshotManifest, snapshot: Snapshot, onStep: Steps): Promise<string[]> {
  const wrong: string[] = []
  for (const { text, result } of m.runs) {
    const guard = new Guard({ upstream: snapshot })
    const again = await runOne(text, m.netuid, m.block, guard)
    onStep(`network off, ${text}: ${again === result ? 'same answer' : again}`)
    if (again !== result) wrong.push(text)
  }
  return wrong
}

/** Fetch a published snapshot; it is written only when its checksum is right. */
export async function pullSnapshot(from: string, folder: string): Promise<SnapshotManifest> {
  const get = async (name: string) => {
    const r = await fetch(`${from.replace(/\/$/, '')}/${name}`)
    if (!r.ok) throw new Usage(`${from}/${name} answered ${r.status}`)
    return new Uint8Array(await r.arrayBuffer())
  }
  const manifest: SnapshotManifest = JSON.parse(new TextDecoder().decode(await get('manifest.json')))
  const file = await get('state.bin.gz')
  const snapshot = await openSnapshot(manifest, file)
  const whole = [...snapshot.states].some(
    ([hash, s]) => hash !== manifest.blockHash && s.kv.has(RUNTIME_CODE),
  )
  // the page keeps one runtime file for all its subnets, one folder up
  const runtime = whole ? undefined : await get(`../runtime-${manifest.spec}.wasm.gz`)
  if (runtime) await addRuntime(manifest, snapshot, gunzipSync(runtime))
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'state.bin.gz'), file)
  if (runtime) await writeFile(join(folder, RUNTIME_FILE), runtime)
  await writeFile(join(folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

export const describeSnapshot = (m: SnapshotManifest): string =>
  `subnet ${m.netuid}, epoch of block ${m.block}, runtime ${m.spec}: ${m.keys} values (${m.knownEmpty} known to be empty), ${(m.bytes / 1e6).toFixed(1)} MB, made ${m.builtAt.slice(0, 10)}`
