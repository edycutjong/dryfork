/**
 * The data the web page starts from, one folder per subnet: a small snapshot, the facts for the change picker, and the
 * answers to the offered changes, computed once when the page is built.
 *
 *   node scripts/page-data.ts --netuid 114                  from the committed snapshot, network off
 *   node scripts/page-data.ts --netuid 44 --live            from the public node (stop other bulk readers first)
 *
 * The small snapshot holds only what a run read. It is written only after every offered change has been run again from
 * it with the network off and given the same answer.
 */

import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { readSnapshot } from '../cli/src/snapshots.ts'
import {
  type EpochFork,
  finalizedHead,
  Guard,
  lastEpoch,
  offeredChanges,
  openEpoch,
  openSnapshot,
  parseChange,
  proveEpoch,
  type Report,
  Snapshot,
  Store,
  sealSnapshot,
  subnetFacts,
  whatIf,
} from '../core/src/index.ts'

const CODE = '0x3a636f6465'
const { values } = parseArgs({
  options: {
    netuid: { type: 'string' },
    block: { type: 'string' },
    live: { type: 'boolean', default: false },
    out: { type: 'string', default: 'web/public/data' },
  },
})
const netuid = Number(values.netuid)
if (!netuid) throw new Error('--netuid is needed')
const log = (s: string) => console.error(`[${netuid}] ${s}`)

// every key the runtime or our readers ask for; bulk loading by the loader is not one of those
const read = new Set<string>()
const { get, page } = Store.prototype
Store.prototype.get = function (key) {
  read.add(key)
  return get.call(this, key)
}
Store.prototype.page = async function (prefix, count, cursor) {
  const keys = await page.call(this, prefix, count, cursor)
  for (const k of keys) read.add(k)
  return keys
}

let source: Snapshot | Guard
let block = values.block ? Number(values.block) : undefined
let head = 0
if (values.live) {
  source = new Guard({ onWait: (s, why) => log(`waiting ${s} s: ${why}`) })
} else {
  const { manifest, snapshot } = await readSnapshot(`snapshots/${netuid}`)
  source = snapshot
  block = manifest.block
  head = manifest.head
}
const recorder = new Snapshot({ node: source })
const guard = () => new Guard({ upstream: recorder })

const last = await lastEpoch(guard(), netuid, block)
log(`epoch in block ${last.block}`)
head ||= (await finalizedHead(guard())).number

const e: EpochFork = await openEpoch({ netuid, block: last.block, guard: guard() }, log)
const offered = await offeredChanges(e)
const facts = await subnetFacts(e)

interface Run {
  text: string
  report?: Report
  error?: { name: string; message: string }
}
/** the parts of a report that must not differ between two runs: everything except how long it took */
const essence = (r: Run) =>
  JSON.stringify(r.report ? { ...r.report, timing: undefined, next: r.report.next } : r.error)

async function run(text: string, up: Guard): Promise<Run> {
  try {
    return { text, report: await whatIf({ netuid, block: last.block, guard: up, change: parseChange(text) }) }
  } catch (err) {
    const { name, message } = err as Error
    if (name !== 'ChainRefused' && name !== 'NothingToMeasure') throw err
    return { text, error: { name, message } }
  }
}

const proof = await proveEpoch({ netuid, block: last.block, guard: guard() })
log(`unchanged: ${proof.equal} of ${proof.entries} values equal mainnet`)
if (proof.equal !== proof.entries) throw new Error('the unchanged epoch does not equal mainnet: not written')

const runs: Run[] = []
for (const text of offered) {
  const r = await run(text, guard())
  log(
    `${text}: ${r.report ? `${r.report.slots.filter((s) => s.moved).length} slots moved` : r.error!.message}`,
  )
  runs.push(r)
}

const forkHash = e.f.hash
// the epoch block's own state is what the check compares with, so it stays whole; the others keep what was read
for (const hash of recorder.states.keys())
  if (hash !== e.real.hash) recorder.prune(hash, read as Set<`0x${string}`>)
const state = recorder.states.get(forkHash)!
const code = state.kv.get(CODE as `0x${string}`)
if (!code) throw new Error('no runtime among the reads')
state.kv.delete(CODE as `0x${string}`)
const raw = Buffer.from(code.slice(2), 'hex')
const wasm = gzipSync(raw, { level: 9 })

const { manifest, file } = await sealSnapshot(recorder, {
  netuid,
  subnetName: facts.name,
  block: last.block,
  blockHash: e.real.hash,
  spec: e.f.spec,
  head,
  runs: runs.map((r) => ({ text: r.text, result: essence(r).length.toString() })),
})
// the runtime goes in its own file: name the hash of that one, not of whichever another block in the state holds
manifest.wasmSha256 = createHash('sha256').update(raw).digest('hex')

// the same answers from the small file alone
const small = await openSnapshot(manifest, file)
small.partial = true
small.states.get(forkHash)!.kv.set(CODE as `0x${string}`, code)
const offline = () => new Guard({ upstream: small })
for (const first of runs) {
  const again = await run(first.text, offline())
  if (essence(again) !== essence(first))
    throw new Error(`the small snapshot answers otherwise for ${first.text}`)
  log(`network off, ${first.text}: the same answer`)
}
const again = await proveEpoch({ netuid, block: last.block, guard: offline() })
if (again.equal !== again.entries || again.entries !== proof.entries)
  throw new Error('the check differs offline')

const dir = `${values.out}/${netuid}`
await mkdir(dir, { recursive: true })
await writeFile(`${values.out}/runtime-${e.f.spec}.wasm.gz`, wasm)
await writeFile(`${dir}/state.bin.gz`, file)
await writeFile(`${dir}/manifest.json`, `${JSON.stringify({ ...manifest, runs: undefined })}\n`)
await writeFile(`${dir}/facts.json`, `${JSON.stringify(facts)}\n`)
await writeFile(
  `${dir}/reports.json`,
  `${JSON.stringify({
    computedAt: new Date().toISOString(),
    control: { entries: proof.entries, equal: proof.equal, moved: proof.moved, movedEqual: proof.movedEqual },
    runs,
  })}\n`,
)
log(
  `${(file.length / 1e6).toFixed(2)} MB state, ${(wasm.length / 1e6).toFixed(2)} MB runtime, ${manifest.keys} keys`,
)
process.exit(0)
