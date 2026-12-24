/**
 * The nightly job's work (.github/workflows/nightly.yml). Into --out, which holds what the `data` branch had:
 *   1. fresh page files (the same as web/public/data), for as many subnets as the minutes allow, oldest first;
 *   2. the newest finished epoch of the page's subnets and of two others, run again and compared with mainnet;
 *      one line each in nightly.jsonl, red rows kept.
 *
 *   node scripts/nightly.ts --out fresh --minutes 8
 *   node scripts/nightly.ts --out web/public/data --only 80      one more row for one subnet
 */
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { parseArgs } from 'node:util'
import { Guard, lastEpoch, proveEpoch } from '../core/src/index.ts'

const PAGE = [114, 44, 80, 13]
/** two more each night, a different pair every day of a month */
const OTHERS = [
  1, 2, 3, 4, 5, 8, 9, 11, 17, 19, 21, 23, 24, 25, 27, 28, 32, 34, 37, 39, 41, 46, 51, 52, 56, 59, 62, 64, 68,
  75,
]

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: 'fresh' },
    minutes: { type: 'string', default: '8' },
    /** one proof row of one subnet, no page files; the note is shown beside it */
    only: { type: 'string' },
    note: { type: 'string' },
  },
})
const out = values.out!
const deadline = Date.now() + Number(values.minutes) * 60_000
const left = () => deadline - Date.now()
/** time kept back from the page files for two or three proof rows */
const PROOF_TIME = 130_000
mkdirSync(`${out}/data`, { recursive: true })

const read = <T>(path: string, fallback: T): T =>
  existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback
type Index = Record<string, { block: number; builtAt: string }>
const index = read<Index>(`${out}/data/index.json`, {})

// 1. page files, the oldest first: they are what a visitor sees, so they get the time first. A subnet that fails or
// runs out of time keeps the file it had; the last minutes are kept for the proof rows
const oldest = (values.only ? [] : [...PAGE]).sort((a, b) =>
  (index[a]?.builtAt ?? '').localeCompare(index[b]?.builtAt ?? ''),
)
let renewed = 0
let proved = 0
for (const netuid of oldest) {
  if (left() < PROOF_TIME + 120_000) break
  // a run that is stopped halfway must not leave a new manifest beside an old state file
  const dir = `${out}/data/${netuid}`
  const before = `${dir}.before`
  if (existsSync(dir)) cpSync(dir, before, { recursive: true })
  const r = spawnSync(
    process.execPath,
    ['scripts/page-data.ts', '--netuid', String(netuid), '--live', '--out', `${out}/data`],
    { stdio: 'inherit', timeout: left() - PROOF_TIME },
  )
  if (r.status !== 0) {
    console.error(`subnet ${netuid}: page files not renewed (exit ${r.status ?? r.signal})`)
    rmSync(dir, { recursive: true, force: true })
    if (existsSync(before)) renameSync(before, dir)
    continue
  }
  rmSync(before, { recursive: true, force: true })
  renewed++
  const m = read(`${out}/data/${netuid}/manifest.json`, { block: 0, builtAt: '' })
  index[netuid] = { block: m.block, builtAt: m.builtAt }
  writeFileSync(`${out}/data/index.json`, `${JSON.stringify(index)}\n`)
}
// 2. proof rows, in what is left
const day = Math.floor(Date.now() / 86_400_000)
const extra = [0, 1].map((i) => OTHERS[(day * 2 + i) % OTHERS.length]!)
/** a row says who started it: the timetable, or a person */
const by = process.env.GITHUB_EVENT_NAME === 'schedule' ? 'schedule' : 'by hand'
const list = values.only ? [Number(values.only)] : [...PAGE.slice(0, 2), ...extra, ...PAGE.slice(2)]
for (const netuid of list) {
  if (left() < 60_000) break
  const started = Date.now()
  // a throttled row gives up in time for the publish step
  const guard = new Guard({
    patience: Math.max(30_000, Math.min(240_000, left())),
    onWait: (s, why) => console.error(`waiting ${s} s: ${why}`),
  })
  const row: Record<string, unknown> = { at: new Date().toISOString(), by, netuid }
  try {
    const { block } = await lastEpoch(guard, netuid)
    const p = await proveEpoch({ netuid, block, guard })
    Object.assign(row, {
      block,
      blockHash: p.mainnetHash,
      spec: p.spec,
      verdict: p.verdict,
      entries: p.entries,
      equal: p.equal,
      moved: p.moved,
      movedEqual: p.movedEqual,
    })
    proved++
  } catch (e) {
    Object.assign(row, { verdict: 'could not run', error: String((e as Error).message).slice(0, 300) })
  } finally {
    await guard.close()
  }
  if (values.note) row.note = values.note
  row.seconds = Math.round((Date.now() - started) / 1000)
  console.log(JSON.stringify(row))
  appendFileSync(`${out}/nightly.jsonl`, `${JSON.stringify(row)}\n`)
}
if (existsSync(`${out}/nightly.jsonl`)) {
  const lines = readFileSync(`${out}/nightly.jsonl`, 'utf8').split('\n').filter(Boolean)
  writeFileSync(`${out}/nightly.jsonl`, `${lines.slice(-300).join('\n')}\n`)
}

// what there is gets published either way (the workflow's last step always runs); a night with nothing new is not green
process.exit(renewed || proved ? 0 : 1)
