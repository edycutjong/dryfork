// How long a first answer takes with nothing kept from before: a new process and an empty cache each time.
// usage: node scripts/bench.mjs snapshot|node [runs]       "snapshot" has the network off, "node" reads mainnet
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform, tmpdir } from 'node:os'
import { join } from 'node:path'

const FILE = 'evidence/bench.json'
const [source, count = '5'] = process.argv.slice(2)
if (source !== 'snapshot' && source !== 'node') throw new Error('say which: snapshot or node')
const { netuid, block } = JSON.parse(readFileSync('snapshots/114/manifest.json', 'utf8'))
const args = ['what-if', '--netuid', netuid, '--block', block, '--split', 'miner=33,validator=rest', '--json']
if (source === 'snapshot') args.push('--offline')

const runs = []
for (let i = 0; i < Number(count); i++) {
  const cache = mkdtempSync(join(tmpdir(), 'dryfork-bench-'))
  const started = performance.now()
  const r = spawnSync(process.execPath, ['dist/dryfork.js', ...args.map(String)], {
    encoding: 'utf8',
    maxBuffer: 2 ** 28,
    env: { ...process.env, DRYFORK_CACHE: cache },
  })
  const seconds = Number(((performance.now() - started) / 1000).toFixed(1))
  rmSync(cache, { recursive: true, force: true })
  if (r.status !== 0) {
    runs.push({ seconds, failed: r.stderr.trim().split('\n').at(-1) })
  } else {
    const { control, timing } = JSON.parse(r.stdout)
    runs.push({
      seconds,
      equal: control.equal,
      of: control.entries,
      requests: timing.requests,
      throttled: timing.throttled,
    })
  }
  console.error(source, runs.at(-1))
}
const good = runs
  .filter((r) => !r.failed)
  .map((r) => r.seconds)
  .sort((a, b) => a - b)
const all = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {}
all[source] = {
  command: `dryfork ${args.join(' ')}`,
  date: new Date().toISOString().slice(0, 10),
  machine: `${cpus()[0].model}, ${platform()} ${arch()}, node ${process.version}`,
  runs,
  failed: runs.length - good.length,
  middle: good[good.length >> 1] ?? null,
  slowest: good.at(-1) ?? null,
}
writeFileSync(FILE, `${JSON.stringify(all, null, 1)}\n`)
