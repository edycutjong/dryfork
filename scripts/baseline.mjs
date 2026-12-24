/**
 * D4, the plain engine measured: Chopsticks 1.6.5 with only a config file against dryfork, on the same machine, the
 * same block, the chain's own runtime and the same node, one after the other. Both go through a small relay that
 * counts what each asks the node for. The plain engine's epoch is then compared with mainnet by the same function
 * dryfork's own proof uses, so "equal" means the same list of values on both sides.
 *
 *   node scripts/baseline.mjs --chopsticks <dir>/node_modules/@acala-network/chopsticks --btcli <venv>/bin/btcli
 *
 * Writes evidence/baseline.json. Nothing is sent to any chain. For the client test the plain node gets a made-up
 * genesis hash, because with its default (mainnet's) a transaction signed on it would be valid on mainnet too.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { WebSocket, WebSocketServer } from 'ws'
import { address, DEV_WALLET, devKey, writeDevWallet } from '../cli/src/dev-wallet.ts'
import { safeEnvironment } from '../cli/src/run.ts'
import { Guard, openEpoch } from '../core/src/index.ts'
import { compareEpoch } from '../core/src/results.ts'

const { values } = parseArgs({
  options: {
    chopsticks: { type: 'string' },
    btcli: { type: 'string' },
    netuid: { type: 'string', default: '114' },
    block: { type: 'string', default: '9780113' },
    out: { type: 'string', default: 'evidence/baseline.json' },
    // plain, dryfork or clients: run one part again and keep the others from the file
    only: { type: 'string' },
  },
})
if (!values.chopsticks) throw new Error('--chopsticks <folder of @acala-network/chopsticks 1.6.5>')
const netuid = Number(values.netuid)
const block = Number(values.block)
const ARCHIVE = 'wss://archive.chain.opentensor.ai:443'
const FAKE_GENESIS = `0x${'d4'.repeat(32)}`
const CAP = 45
class GaveUp extends Error {}

/** passes everything to the node and counts it; `genesis` replaces the answer to "what is block 0?" */
async function relay(genesis) {
  const counts = { requests: 0, byMethod: {}, singleReads: 0, bulkRequests: 0, bulkKeys: 0, refused: 0 }
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise((done) => server.on('listening', done))
  server.on('connection', (client) => {
    const up = new WebSocket(ARCHIVE, { maxPayload: 256 * 1024 * 1024 })
    const waiting = []
    const zero = new Set()
    up.on('open', () => {
      for (const m of waiting.splice(0)) up.send(m)
    })
    client.on('message', (raw) => {
      const text = String(raw)
      const { id, method, params } = JSON.parse(text)
      counts.requests++
      counts.byMethod[method] = (counts.byMethod[method] ?? 0) + 1
      if (method === 'state_getStorage') counts.singleReads++
      if (method === 'state_queryStorageAt') {
        counts.bulkRequests++
        counts.bulkKeys += params[0].length
      }
      if (method === 'chain_getBlockHash' && Number(params?.[0]) === 0) zero.add(id)
      if (up.readyState === WebSocket.OPEN) up.send(text)
      else waiting.push(text)
    })
    up.on('message', (raw) => {
      let text = String(raw)
      if (/rate limit|work limit|too many requests/i.test(text.slice(0, 400))) counts.refused++
      if (genesis && zero.size) {
        const answer = JSON.parse(text)
        if (zero.delete(answer.id)) text = JSON.stringify({ ...answer, result: genesis })
      }
      if (client.readyState === WebSocket.OPEN) client.send(text)
    })
    up.on('error', () => client.close())
    up.on('close', () => client.close())
    client.on('close', () => up.close())
  })
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    counts,
    close: () => {
      for (const c of server.clients) c.terminate()
      server.close()
    },
  }
}

const rpc = (url) => {
  const ws = new WebSocket(url, { maxPayload: 256 * 1024 * 1024 })
  const open = new Promise((done, stop) => ws.once('open', done).once('error', stop))
  const pending = new Map()
  let next = 0
  ws.on('message', (raw) => {
    const { id, result, error } = JSON.parse(String(raw))
    const p = pending.get(id)
    pending.delete(id)
    if (error) p?.stop(new Error(`${error.message} ${JSON.stringify(error.data ?? '')}`))
    else p?.done(result)
  })
  return {
    ask: async (method, params = []) => {
      await open
      const id = ++next
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      return new Promise((done, stop) => pending.set(id, { done, stop }))
    },
    close: () => ws.close(),
  }
}

const work = mkdtempSync(join(tmpdir(), 'dryfork-baseline-'))
const keepLog = (text) => {
  // a folder of its own: a fixed name in the shared temp folder could be somebody else's link
  const log = join(mkdtempSync(join(tmpdir(), 'dryfork-baseline-log-')), 'chopsticks.log')
  writeFileSync(log, text)
  return `${text.slice(-1500)}\n(all of it: ${log})`
}

/** `chopsticks --config`, with the lines given; resolves when it listens */
async function plain(port, endpoint, extra = '') {
  const config = join(work, `plain-${port}.yml`)
  writeFileSync(
    config,
    `endpoint: ${endpoint}\nblock: ${block - 1}\nport: ${port}\nhost: 127.0.0.1\nmock-signature-host: false\nallow-unresolved-imports: true\n${extra}`,
  )
  const started = Date.now()
  const child = spawn(process.execPath, [join(values.chopsticks, 'chopsticks.cjs'), `--config=${config}`], {
    cwd: work,
    env: { PATH: process.env.PATH, HOME: work, LOG_LEVEL: 'info' },
  })
  let said = ''
  await new Promise((done, stop) => {
    const hear = (d) => {
      said += d
      if (/listening/i.test(said)) done()
    }
    child.stdout.on('data', hear)
    child.stderr.on('data', hear)
    child.on('exit', () => stop(new Error(`chopsticks did not start: ${keepLog(said)}`)))
    setTimeout(
      () => stop(new Error(`chopsticks did not listen in 5 min: ${said.slice(-1500)}`)),
      300_000,
    ).unref()
  })
  const at = /listening[^\n]*?((?:\d{1,3}\.){3}\d{1,3}|localhost)?:(\d+)/i.exec(said)
  return { child, url: `ws://127.0.0.1:${at?.[2] ?? port}`, started, said: () => said }
}

const kept = values.only && existsSync(values.out) ? JSON.parse(readFileSync(values.out, 'utf8')) : {}
const wants = (part) => !values.only || values.only === part
const save = () => writeFileSync(values.out, `${JSON.stringify(result, null, 2)}\n`)
const result = {
  ...kept,
  measured: new Date().toISOString(),
  machine: { cpu: cpus()[0].model, arch: arch(), platform: platform(), node: process.version },
  netuid,
  block,
  node: ARCHIVE,
}

// ---- the plain engine: one block, from an empty memory
if (wants('plain')) {
  console.log('plain Chopsticks: forking')
  const r = await relay()
  const p = await plain(18_000 + (process.pid % 1000), r.url)
  const node = rpc(p.url)
  const out = {
    version: '1.6.5',
    config: ['endpoint', 'block', 'port', 'mock-signature-host: false', 'allow-unresolved-imports: true'],
  }
  try {
    out.startSeconds = (Date.now() - p.started) / 1000
    console.log(`plain Chopsticks: listening after ${out.startSeconds.toFixed(1)} s, building block ${block}`)
    // shown every minute, and the answer if the block is not there after CAP minutes
    const watch = setInterval(() => {
      const c = r.counts
      console.log(
        `  ${Math.round((Date.now() - p.started) / 60_000)} min: ${c.requests} requests, ${c.singleReads} single reads, ${c.bulkKeys} keys in bulk, ${c.refused} refused`,
      )
    }, 60_000)
    let cap
    const hash = await Promise.race([
      node.ask('dev_newBlock', []),
      new Promise((done) => {
        cap = setTimeout(() => done(null), CAP * 60_000)
      }),
    ])
    clearInterval(watch)
    clearTimeout(cap)
    out.secondsToEpochBlock = (Date.now() - p.started) / 1000
    out.asked = structuredClone(r.counts)
    if (!hash) {
      out.secondsToEpochBlock = null
      out.gaveUpAfterMinutes = CAP
      throw new GaveUp()
    }
    const built = Number((await node.ask('chain_getHeader', [hash])).number)
    if (built !== block)
      throw new Error(`no block was built: the head is still ${built}. ${keepLog(p.said())}`)
    console.log(`plain Chopsticks: block built after ${out.secondsToEpochBlock.toFixed(1)} s`)

    // the comparison reads the node too; its own reads go straight to the archive and are not counted
    const e = await openEpoch({ netuid, block, guard: new Guard(), cache: undefined }, (s) =>
      console.log(`  ${s}`),
    )
    // keys are asked for a page at a time: one by one, the comparison itself would take longer than the block
    const after = new Map()
    const layer = {
      get: async (key) => (await node.ask('state_getStorage', [key, hash])) ?? undefined,
      findNextKey: async (map, key) => {
        if (!after.has(key)) {
          const page = await node.ask('state_getKeysPaged', [map, 1000, key, hash])
          if (!page.length) return undefined
          for (let i = 0, last = key; i < page.length; last = page[i++]) after.set(last, page[i])
        }
        return after.get(key)
      },
    }
    const c = await compareEpoch(
      e.f,
      netuid,
      { number: block, layer, diff: new Map(), outcomes: [] },
      e.real.hash,
    )
    out.values = {
      compared: c.entries,
      equal: c.equal,
      moved: c.moved,
      movedEqual: c.movedEqual,
      epochRan: c.epochRan,
      differing: c.differences.map((d) => d.name),
    }
    out.genesisHashServed = await node.ask('chain_getBlockHash', [0])
    out.mainnetGenesisHash = await chainGenesis()
    out.signaturesValidOnMainnet = out.genesisHashServed === out.mainnetGenesisHash
    await e.f.guard.close()
  } catch (e) {
    if (!(e instanceof GaveUp)) throw e
    console.log(`plain Chopsticks: no block after ${CAP} minutes`)
  } finally {
    node.close()
    p.child.kill('SIGKILL')
    r.close()
  }
  result.plain = out
  save()
}

async function chainGenesis() {
  const n = rpc(ARCHIVE)
  const hash = await n.ask('chain_getBlockHash', [0])
  n.close()
  return hash
}

// ---- dryfork, the same block, no disk cache
if (wants('dryfork')) {
  console.log('dryfork: proving the same block')
  const r = await relay()
  const started = Date.now()
  const run = await new Promise((done) => {
    const child = spawn(
      process.execPath,
      [
        'cli/src/bin.ts',
        'prove',
        '--netuid',
        String(netuid),
        '--block',
        String(block),
        '--endpoint',
        r.url,
        '--no-cache',
        '--json',
      ],
      { env: { ...process.env, LOG_LEVEL: 'error', DRYFORK_CACHE: join(work, 'empty-cache') } },
    )
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('exit', (code) => done({ code, out, err }))
  })
  r.close()
  if (run.code !== 0) throw new Error(`dryfork prove gave ${run.code}: ${run.err.slice(-800)}`)
  const proof = JSON.parse(run.out)
  result.dryfork = {
    secondsToVerdict: (Date.now() - started) / 1000,
    asked: structuredClone(r.counts),
    values: {
      compared: proof.entries,
      equal: proof.equal,
      moved: proof.moved,
      movedEqual: proof.movedEqual,
      verdict: proof.verdict,
    },
  }
  console.log(`dryfork: ${proof.verdict} after ${result.dryfork.secondsToVerdict.toFixed(1)} s`)
}

// ---- unmodified btcli against the plain engine
save()
if (values.btcli && wants('clients')) {
  console.log('plain Chopsticks: btcli')
  const bob = address((await devKey('Bob')).publicKey)
  // the config file gives the test account money (more than anybody holds, so the call is worthless anywhere else)
  // and the node a made-up genesis hash
  const extra = `import-storage:\n  System:\n    BlockHash:\n      - - [0]\n        - '${FAKE_GENESIS}'\n    Account:\n      - - ['${address((await devKey('Alice')).publicKey)}']\n        - { providers: 1, data: { free: '10000000000000000' } }\n`
  const out = { btcli: null, read: null, send: null }
  const r = await relay(FAKE_GENESIS)
  const p = await plain(19_000 + (process.pid % 1000), r.url, extra)
  const port = Number(new URL(p.url).port)
  const home = join(work, 'home')
  try {
    const node = rpc(p.url)
    const served = await node.ask('chain_getBlockHash', [0])
    if (served !== FAKE_GENESIS)
      throw new Error(`the plain node still serves ${served}: nothing is signed against it`)
    await writeDevWallet(home)
    const env = safeEnvironment({ url: p.url, port }, home, join(work, 'guard.txt'))
    const btcli = (...args) => {
      const s = spawnSync(values.btcli, ['--json', ...args], { env, encoding: 'utf8', timeout: 240_000 })
      const last = `${s.stderr}\n${s.stdout}`.trim().split('\n').filter(Boolean).slice(-3).join(' | ')
      // btcli's own words, where it gave any
      const message = /"message": ("(?:[^"\\]|\\.)*")/.exec(`${s.stdout}${s.stderr}`)?.[1]
      return {
        code: s.status,
        ok: s.status === 0 && !/"success": false/.test(s.stdout),
        said: (message ? JSON.parse(message) : last).slice(-400),
      }
    }
    out.btcli = spawnSync(values.btcli, ['--version'], { env, encoding: 'utf8' }).stdout.trim()
    out.read = btcli('subnets', 'hyperparameters', String(netuid))
    out.send = btcli(
      'tx',
      'transfer',
      '-w',
      DEV_WALLET,
      '--dest',
      bob,
      '--amount-tao',
      '9000000',
      '--no-mev-shield',
      '-y',
    )
    node.close()
  } finally {
    p.child.kill('SIGKILL')
    r.close()
  }
  result.plainClients = out
  console.log(JSON.stringify(out, null, 2))
}

save()
rmSync(work, { recursive: true, force: true })
console.log(`written to ${values.out}`)
process.exit(0)
