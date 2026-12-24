/**
 * The part of /proof that changes after the page is built: releases the watcher compared, and last nights' rows. Read
 * from the `data` branch; until the repository is public that answers 404 and the copy built with the page is shown.
 */
import type { Watched } from '../../scripts/watch.ts'

const FRESH = 'https://raw.githubusercontent.com/edycutjong/dryfork/data/'

interface Night {
  at: string
  netuid: number
  block?: number
  verdict: string
  entries?: number
  equal?: number
  error?: string
  /** rows from before this was recorded were all started by hand */
  by?: string
  note?: string
}

const el = (tag: string, text = '', cls = '') => {
  const e = document.createElement(tag)
  if (text) e.textContent = text
  if (cls) e.className = cls
  return e
}
const when = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
const read = async (name: string): Promise<{ text: string; fresh: boolean } | null> => {
  for (const [url, fresh] of [
    [`${FRESH}${name}`, true],
    [`/data/${name}`, false],
  ] as const) {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) }).catch(() => null)
    if (r?.ok) return { text: await r.text(), fresh }
  }
  return null
}

const table = (heads: string[], rows: { cells: string[]; bad?: boolean }[], verdict = heads.length - 1) => {
  const scroll = el('div', '', 'scroll')
  const t = el('table')
  const head = el('tr')
  head.append(...heads.map((h) => el('th', h)))
  const thead = el('thead')
  thead.append(head)
  const body = el('tbody')
  for (const row of rows) {
    const tr = el('tr', '', row.bad ? 'miss' : '')
    tr.append(...row.cells.map((c, i) => el(i ? 'td' : 'th', c, i === verdict ? 'verdict' : '')))
    body.append(tr)
  }
  t.append(thead, body)
  scroll.append(t)
  return scroll
}

async function releases(into: HTMLElement) {
  const got = await read('watch.json')
  if (!got) return into.append(el('p', 'No release has been compared yet.'))
  const list = (JSON.parse(got.text) as Watched[]).slice().reverse()
  for (const r of list) {
    into.append(
      el(
        'p',
        `v${r.from} → v${r.spec}, published ${when(r.published)}. ${
          r.delayMinutes === null
            ? `Compared ${when(r.finished)}, when the watcher was set up: not a measure of its delay.`
            : `Compared by itself ${r.delayMinutes} minutes after it was published.`
        }`,
        'figure',
      ),
      table(
        ['subnet', 'epoch block', 'mainnet check', 'what changes'],
        r.subnets.map((s) => ({
          bad: !!s.error || (!!s.control && s.control.equal !== s.control.entries),
          cells: [
            String(s.netuid),
            s.block ? s.block.toLocaleString('en-US') : '–',
            s.control ? `${s.control.equal} of ${s.control.entries} values equal` : '–',
            s.error
              ? `could not run: ${s.error}`
              : s.passed
                ? `not compared: ${s.passed}`
                : s.lose || s.gain
                  ? `${s.lose} slots lose, ${s.gain} gain`
                  : s.pots?.length
                    ? `no slot moves in this epoch; the pots fill differently (${s.pots.join(', ')})`
                    : 'no slot and no pot moves',
          ],
        })),
      ),
    )
  }
  if (!got.fresh) into.append(el('p', 'Shown: the copy made when this page was built.'))
}

/** a storage key is as long as a line and says nothing to a reader; the row in the file has all of it */
const short = (error: string) => error.replace(/0x([0-9a-f]{8})[0-9a-f]{12,}/g, '0x$1…')

async function nights(into: HTMLElement) {
  const got = await read('nightly.jsonl')
  if (!got) return into.append(el('p', 'No nightly row yet.'))
  const rows = got.text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Night)
    .reverse()
    .slice(0, 30)
  const good = rows.filter((r) => r.verdict.startsWith('equal')).length
  into.append(
    el(
      'p',
      `${good} of the newest ${rows.length} rows equal mainnet.${rows.some((r) => r.by === 'schedule') ? '' : ' All of them were started by hand: the timetable has not started one yet.'}`,
      'figure',
    ),
    table(
      ['subnet', 'verdict', 'values equal', 'epoch block', 'run', 'started'],
      rows.map((r) => ({
        bad: !r.verdict.startsWith('equal'),
        cells: [
          String(r.netuid),
          `${r.error ? `${r.verdict}: ${short(r.error)}` : r.verdict}${r.note ? ` (${r.note})` : ''}`,
          r.entries ? `${r.equal} of ${r.entries}` : '–',
          r.block ? r.block.toLocaleString('en-US') : '–',
          when(r.at),
          r.by === 'schedule' ? 'by the timetable' : 'by hand',
        ],
      })),
      1,
    ),
  )
  if (!got.fresh) into.append(el('p', 'Shown: the copy made when this page was built.'))
}

const part = (id: string, fill: (into: HTMLElement) => Promise<unknown>) => {
  const into = document.getElementById(id)
  if (into) fill(into).catch((e) => into.append(el('p', `Could not be read: ${(e as Error).message}`)))
}
part('releases', releases)
part('nights', nights)
