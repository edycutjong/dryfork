// Where btcli and the SDK go when their node dies, or when a script names none. Recording servers stand in for every
// other address that Python's sockets ask for, so nothing leaves this machine. Each program runs twice: as it is, which shows whether it
// would have left, and under `dryfork run`, where the recorder must stay empty.
// usage: node scripts/check-escape.mjs <folder of a Python with bittensor installed>   (reads the bundled snapshot only)
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startNode } from '../cli/src/local-node.ts'
import { announce } from '../cli/src/run.ts'
import { readSnapshot } from '../cli/src/snapshots.ts'
import { Guard } from '../core/src/index.ts'

const python = join(process.argv[2] ?? '.venv/bin', 'python')
const { snapshot, manifest } = await readSnapshot('snapshots/114')

/** the real local node behind a door that can be shut in the middle of a program: from there on it is dead for the client */
const { netuid, block } = manifest
const node = await startNode({ guard: new Guard({ upstream: snapshot }), netuid, block: block - 1 })

const recorder = async () => {
  const seen = []
  const server = createServer((socket) => {
    const entry = { host: null }
    seen.push(entry)
    socket.on('error', () => {})
    socket.once('data', (d) => {
      // the first bytes of an encrypted connection name the host in clear
      entry.host = /[a-z0-9-]+(\.[a-z0-9-]+)+/.exec(d.toString('latin1'))?.[0] ?? null
      socket.destroy()
    })
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  return { seen, port: server.address().port, close: () => server.close() }
}
const door = async () => {
  const open = new Set()
  let asked
  const talked = new Promise((ok) => (asked = ok))
  const { connect } = await import('node:net')
  const server = createServer((socket) => {
    const inner = connect(new URL(node.url).port, '127.0.0.1')
    for (const s of [socket, inner]) {
      open.add(s)
      s.on('error', () => {})
      s.on('close', () => {
        socket.destroy()
        inner.destroy()
      })
    }
    socket.pipe(inner)
    inner.pipe(socket)
    // more than the handshake came back: the program is talking to its node
    let bytes = 0
    inner.on('data', (d) => {
      bytes += d.length
      if (bytes > 2000) asked()
    })
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const shut = () => {
    server.close()
    for (const s of open) s.destroy()
  }
  return { port: server.address().port, talked, shut }
}

const loop = (more = '') => `import os, time, bittensor as bt
c = bt.Subtensor(network=os.environ["BT_NETWORK"]${more})
for i in range(300):
  c.read("subnet_hyperparameters", netuid=${netuid}); time.sleep(0.2)
print("REACHED")`
const BARE = `import bittensor as bt
bt.Subtensor().read("subnet_hyperparameters", netuid=${netuid})
print("REACHED")`
// Given an address, this version of the SDK has no second one of its own: `leaves` says what is expected of the free run.
const CASES = [
  { name: 'SDK script with a bare Subtensor()', args: ['-c', BARE], dies: false, leaves: true },
  {
    name: 'SDK script with a public fallback, its node dies half way',
    args: ['-c', loop(', fallback_endpoints=["wss://lite.chain.opentensor.ai:443"]')],
    dies: true,
    leaves: true,
  },
  { name: 'SDK script, its node dies half way', args: ['-c', loop()], dies: true, leaves: false },
  {
    name: 'btcli, its node dies half way',
    args: ['subnets', 'hyperparameters', String(netuid)],
    dies: true,
    leaves: false,
  },
]

async function run({ args, dies }, guarded) {
  const [out, way] = [await recorder(), await door()]
  const home = mkdtempSync(join(tmpdir(), 'dryfork-escape-'))
  const forget = announce({ ...node, url: `ws://127.0.0.1:${way.port}`, port: way.port })
  const program = [python, 'scripts/stand_in.py', String(out.port), String(way.port), ...args]
  const env = { ...process.env, LOG_LEVEL: 'error' }
  const child = guarded
    ? spawn(process.execPath, ['cli/src/bin.ts', 'run', '--port', String(way.port), '--', ...program], {
        env,
      })
    : spawn(program[0], program.slice(1), {
        env: { ...env, HOME: home, BT_NETWORK: `ws://127.0.0.1:${way.port}` },
      })
  let all = ''
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (all += d))
  const done = new Promise((ok) => child.on('exit', ok))
  let killed = false
  if (dies) {
    await Promise.race([way.talked, done])
    killed = child.exitCode === null
    way.shut()
  }
  const limit = setTimeout(() => child.kill('SIGKILL'), 60_000)
  const code = await done
  clearTimeout(limit)
  forget()
  out.close()
  if (!dies) way.shut()
  rmSync(home, { recursive: true, force: true })
  return {
    connections: out.seen.length,
    hosts: [...new Set(out.seen.map((s) => s.host).filter(Boolean))],
    exit: code,
    ...(dies && { killed }),
    finished: all.includes('REACHED'),
    guardReportedIn: guarded ? !all.includes('not guarded') : undefined,
    refused: [...new Set(all.match(/(?<=dryfork: refused ).*/g) ?? [])],
    all,
  }
}

const results = []
for (const c of CASES) {
  const [free, held] = [await run(c, false), await run(c, true)]
  const ok =
    held.connections === 0 &&
    held.guardReportedIn &&
    // a program that would have left was stopped by the guard, and not by something else that went wrong
    (c.leaves ? held.exit === 5 && held.refused.length > 0 : held.exit !== 0) &&
    !held.finished &&
    free.connections > 0 === c.leaves &&
    (!c.dies || (free.killed && held.killed))
  console.log(
    `${ok ? 'ok    ' : 'FAILED'} ${c.name}: as it is ${free.connections} connections (${free.hosts.join(', ')}), under dryfork run ${held.connections}`,
  )
  if (!ok) console.log(free.all.slice(-1500), '\n----\n', held.all.slice(-1500))
  const clean = ({ all: _, ...r }) => r
  results.push({ name: c.name, ok, asItIs: clean(free), underDryforkRun: clean(held) })
}
await node.close()
const version = spawnSync(python, ['-c', 'import importlib.metadata as m; print(m.version("bittensor"))'], {
  encoding: 'utf8',
}).stdout.trim()
writeFileSync(
  'evidence/escape.json',
  `${JSON.stringify({ bittensor: version, date: new Date().toISOString(), note: 'every other address that Python sockets asked for was answered by a recorder on this machine', results }, null, 1)}\n`,
)
process.exit(results.every((r) => r.ok) ? 0 : 1)
