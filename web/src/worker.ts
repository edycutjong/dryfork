/**
 * The engine, off the page's own thread. The same core the command line uses: a trimmed snapshot answers first, and
 * whatever it does not hold is read from the public node, never guessed.
 */
import {
  type Cache,
  Guard,
  lastEpoch,
  OfflineRead,
  offeredChanges,
  openEpoch,
  openSnapshot,
  parseChange,
  RUNTIME_CODE,
  type Snapshot,
  type SnapshotManifest,
  type Store,
  type StoreData,
  subnetFacts,
  whatIf,
} from '@dryfork/core'
import { hexToU8a, u8aToHex } from '@polkadot/util'
import type { Answer, Ask } from './protocol.ts'

const post = (a: Answer) => (self as unknown as Worker).postMessage(a)
const base = new URL('/data/', self.location.href)

/** what was read from the node during this visit, so that a second question does not read it again */
const memory: Cache = (() => {
  const kept = new Map<string, StoreData>()
  return {
    async load(store: Store) {
      const d = kept.get(store.hash)
      if (d) store.fromData(d)
      return !!d
    },
    async save(store: Store) {
      kept.set(store.hash, store.toData())
    },
  }
})()

const hex = (bytes: Uint8Array) => {
  let out = '0x'
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out as `0x${string}`
}
const get = async (path: string, from: URL | string = base): Promise<Response> => {
  const r = await fetch(new URL(path, from))
  if (!r.ok) throw new Error(`${path} answered ${r.status}`)
  return r
}
const unzip = async (r: Response) =>
  new Uint8Array(await new Response(r.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())

const runtimes = new Map<number, Promise<`0x${string}`>>()
const snapshots = new Map<string, Promise<{ manifest: SnapshotManifest; snapshot: Snapshot } | null>>()

function bundled(netuid: number, id: number, from: string = base.href) {
  const at = `${from}${netuid}`
  let s = snapshots.get(at)
  if (!s) {
    s = (async () => {
      const r = await fetch(new URL(`${netuid}/manifest.json`, from))
      if (!r.ok) return null
      const manifest: SnapshotManifest = await r.json()
      post({ type: 'step', id, text: `loading the state of block ${manifest.block - 1}` })
      let code = runtimes.get(manifest.spec)
      if (!code) {
        code = get(`runtime-${manifest.spec}.wasm.gz`, from).then(unzip).then(hex)
        code.catch(() => runtimes.delete(manifest.spec))
        runtimes.set(manifest.spec, code)
      }
      const file = new Uint8Array(await (await get(`${netuid}/state.bin.gz`, from)).arrayBuffer())
      const snapshot = await openSnapshot(manifest, file)
      // the runtime is one file for every subnet; here it goes back where the chain keeps it
      const wasm = await code
      // the runtime decides who is paid: it has to be the file the manifest was made with
      const digest = await crypto.subtle.digest('SHA-256', hexToU8a(wasm) as Uint8Array<ArrayBuffer>)
      // files made before the manifest named it carry an empty hash
      if (manifest.wasmSha256 && u8aToHex(new Uint8Array(digest)).slice(2) !== manifest.wasmSha256) {
        runtimes.delete(manifest.spec)
        throw new Error(
          `the runtime file for spec ${manifest.spec} is not the one this snapshot was made with`,
        )
      }
      for (const [hash, state] of snapshot.states)
        if (hash !== manifest.blockHash && !state.kv.has(RUNTIME_CODE)) state.kv.set(RUNTIME_CODE, wasm)
      post({
        type: 'step',
        id,
        text: `checked SHA-256 of the state${manifest.wasmSha256 ? ' and the runtime' : ''}: ${manifest.keys.toLocaleString('en-US')} values, runtime ${manifest.spec}`,
      })
      return { manifest, snapshot }
    })()
    s.catch(() => snapshots.delete(at))
    snapshots.set(at, s)
  }
  return s
}

/** a connection to the public node for one question; `opened` closes it when the question is answered */
const node = (id: number, opened: Guard[]) => {
  const guard = new Guard({
    patience: 90_000,
    onWait: (s) => post({ type: 'step', id, text: 'the public node asked us to slow down', waiting: s }),
  })
  opened.push(guard)
  return guard
}

const stepper = (id: number) => (text: string) => post({ type: 'step', id, text })

async function run(a: Extract<Ask, { type: 'run' }>, opened: Guard[]) {
  const change = parseChange(a.change)
  const started = performance.now()
  const onStep = stepper(a.id)
  const onChecked = ({ entries, equal }: { entries: number; equal: number }) =>
    post({ type: 'checked', id: a.id, entries, equal })
  const done = (report: Awaited<ReturnType<typeof whatIf>>, from: 'snapshot' | 'node' | 'both') =>
    post({ type: 'done', id: a.id, report, seconds: (performance.now() - started) / 1000, from })

  const file = a.live ? null : await bundled(a.netuid, a.id, a.data)
  if (file) {
    const { manifest, snapshot } = file
    snapshot.partial = true
    const offline = new Guard({ upstream: snapshot })
    // the engine counts its reads as requests; here they are answered by the file, and nothing leaves the page
    const fromFile = (text: string) => onStep(text.replace(/ in \d+ requests$/, " from the page's own file"))
    try {
      return done(
        await whatIf({
          netuid: a.netuid,
          block: manifest.block,
          change,
          guard: offline,
          onStep: fromFile,
          onChecked,
        }),
        'snapshot',
      )
    } catch (e) {
      if (!(e instanceof OfflineRead)) throw e
      onStep('the file does not hold all this change needs: reading the rest from the public node')
      const guard = new Guard({ upstream: snapshot.over(node(a.id, opened), false) })
      return done(
        await whatIf({ netuid: a.netuid, block: manifest.block, change, guard, onStep, onChecked }),
        'both',
      )
    }
  }
  onStep('asking the public node for the newest finished epoch')
  const guard = node(a.id, opened)
  const report = await whatIf({ netuid: a.netuid, change, guard, cache: memory, onStep, onChecked })
  done(report, 'node')
}

/** a subnet the page has no file for: what it looks like, and which questions to offer */
async function load(a: Extract<Ask, { type: 'load' }>, opened: Guard[]) {
  const guard = node(a.id, opened)
  const onStep = stepper(a.id)
  onStep('asking the public node for the newest finished epoch')
  const last = await lastEpoch(guard, a.netuid)
  const e = await openEpoch({ netuid: a.netuid, block: last.block, guard, cache: memory }, onStep)
  const facts = await subnetFacts(e)
  const offered = await offeredChanges(e)
  await memory.save(e.f.store)
  post({ type: 'loaded', id: a.id, facts, offered })
}

self.onmessage = async (event: MessageEvent<Ask>) => {
  const a = event.data
  const opened: Guard[] = []
  try {
    await (a.type === 'run' ? run(a, opened) : load(a, opened))
  } catch (e) {
    const { name, message } = e as Error
    post({ type: 'failed', id: a.id, name, message })
  } finally {
    // an open socket would outlive the question and count against this visitor at the node
    for (const guard of opened) void guard.close()
  }
}
