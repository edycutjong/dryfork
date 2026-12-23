/**
 * The watcher (.github/workflows/watch.yml): when the core team publishes a runtime release that was not compared yet,
 * run the newest epoch of a few subnets under the release before it and under the new one, and write what changed and
 * how long after publication the answer was there. Writes <out>/watch.json.
 *
 *   node scripts/watch.ts --out fresh            the releases not yet seen; the first run takes the newest one only
 *   node scripts/watch.ts --out fresh --check    exit 10 when there is a new release, 0 when not; reads GitHub only
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { DiskCache } from '../core/src/cache.ts'
import { Guard, isPassedOver, losers, potsMoved, upgrade, winners } from '../core/src/index.ts'

const SUBNETS = [114, 44, 80]
const API = 'https://api.github.com/repos/RaoFoundation/subtensor/releases?per_page=30'

export interface Watched {
  spec: number
  from: number
  published: string
  /** when our run began and ended */
  started: string
  finished: string
  /** minutes from the release's publication to the finished report; null for a release compared long after */
  delayMinutes: number | null
  subnets: {
    netuid: number
    block?: number
    lose?: number
    gain?: number
    pots?: string[]
    control?: { entries: number; equal: number }
    passed?: string
    error?: string
  }[]
}

const { values } = parseArgs({
  options: { out: { type: 'string', default: 'fresh' }, check: { type: 'boolean', default: false } },
})
const file = `${values.out}/watch.json`
const done: Watched[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []

const token = process.env.GH_TOKEN
const r = await fetch(API, { headers: token ? { authorization: `Bearer ${token}` } : {} })
if (!r.ok) throw new Error(`GitHub answered ${r.status} for the list of releases`)
const releases = ((await r.json()) as { tag_name: string; published_at: string; draft: boolean }[])
  .filter((x) => !x.draft && /^v\d+$/.test(x.tag_name))
  .map((x) => ({ spec: Number(x.tag_name.slice(1)), published: x.published_at }))
  .sort((a, b) => a.spec - b.spec)

const newest = Math.max(0, ...done.map((d) => d.spec))
const fresh = done.length ? releases.filter((x) => x.spec > newest) : releases.slice(-1)
if (values.check) {
  console.log(
    fresh.length ? `new: ${fresh.map((x) => `v${x.spec}`).join(', ')}` : `nothing newer than v${newest}`,
  )
  process.exit(fresh.length ? 10 : 0)
}
if (!fresh.length) {
  console.log(`nothing newer than v${newest}`)
  process.exit(0)
}

// one release per run: the next run, an hour or so later, takes the next
const release = fresh[0]!
const from = releases.filter((x) => x.spec < release.spec).at(-1)!.spec
const started = new Date()
const entry: Watched = {
  spec: release.spec,
  from,
  published: release.published,
  started: started.toISOString(),
  finished: '',
  delayMinutes: null,
  subnets: [],
}
const cache = new DiskCache()
for (const netuid of SUBNETS) {
  const guard = new Guard({ onWait: (s, why) => console.error(`waiting ${s} s: ${why}`) })
  try {
    const [report] = await upgrade({ netuid, from, to: release.spec, guard, cache, codes: cache.codes })
    if (isPassedOver(report!)) entry.subnets.push({ netuid, passed: report.skipped })
    else
      entry.subnets.push({
        netuid,
        block: report!.epochBlock,
        lose: losers(report!).length,
        gain: winners(report!).length,
        pots: potsMoved(report!),
        control: { entries: report!.control.entries, equal: report!.control.equal },
      })
  } catch (e) {
    entry.subnets.push({ netuid, error: String((e as Error).message).slice(0, 300) })
  } finally {
    await guard.close()
  }
  console.log(JSON.stringify(entry.subnets.at(-1)))
}
entry.finished = new Date().toISOString()
// the first run compares a release that may be weeks old: that is not the watcher's delay
if (done.length)
  entry.delayMinutes = Math.round((Date.parse(entry.finished) - Date.parse(entry.published)) / 60_000)
// a run where nothing could be compared is tried again next time
if (entry.subnets.every((s) => s.error)) {
  console.error('no subnet could be compared: not recorded')
  process.exit(1)
}
mkdirSync(values.out!, { recursive: true })
writeFileSync(file, `${JSON.stringify([...done, entry].slice(-40), null, 1)}\n`)
console.log(
  `v${from} -> v${release.spec}: recorded${entry.delayMinutes === null ? '' : `, ${entry.delayMinutes} minutes after publication`}`,
)
// the runtime's workers would keep the process alive after the work is done (seen on 23 Dec: 11 idle minutes, then
// the job's time limit, and nothing published)
process.exit(0)
