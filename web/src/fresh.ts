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

const table = (heads: string[], rows: { cells: string[]; bad?: boolean }[]) => {
  const scroll = el('div', '', 'scroll')
  const t = el('table')
  const head = el('tr')
  head.append(...heads.map((h) => el('th', h)))
  const thead = el('thead')
  thead.append(head)
  const body = el('tbody')
  for (const row of rows) {
    const tr = el('tr', '', row.bad ? 'miss' : '')
    tr.append(...row.cells.map((c, i) => el(i ? 'td' : 'th', c, i === row.cells.length - 1 ? 'verdict' : '')))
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
    el('p', `${good} of the newest ${rows.length} rows equal mainnet.`, 'figure'),
    table(
      ['subnet', 'run', 'started', 'epoch block', 'values equal', 'verdict'],
      rows.map((r) => ({
        bad: !r.verdict.startsWith('equal'),
        cells: [
          String(r.netuid),
          when(r.at),
          r.by === 'schedule' ? 'by the timetable' : 'by hand',
          r.block ? r.block.toLocaleString('en-US') : '–',
          r.entries ? `${r.equal} of ${r.entries}` : '–',
          `${r.error ? `${r.verdict}: ${r.error}` : r.verdict}${r.note ? ` (${r.note})` : ''}`,
        ],
      })),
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
