/**
 * The public proof page: every row of evidence/proof.jsonl, misses first, group C on top, with the counts beside every
 * figure. A row that has not run is not a pass, and the page says how many have run.
 *
 *   node scripts/proof-page.ts      writes web/proof/index.html (made again at every build, never edited)
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { RESULT_SET } from '../core/src/results.ts'
import { STYLE } from '../core/src/view/style.ts'
import { escapeText } from '../core/src/view/text.ts'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const lines = read('evidence/proof.jsonl')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l))
// the newest line of a row stands: a row that could not run is tried again
const rows = [...new Map(lines.map((l) => [String(l.row), l])).values()]

const listed: Record<string, number> = {
  C: JSON.parse(read('evidence/proof-changes-v1.json')).rows.length,
  M: JSON.parse(read('evidence/proof-mechanisms-v1.json')).rows.length,
}
for (const r of JSON.parse(read('evidence/proof-epochs-v1.json')).rows)
  listed[r.set] = (listed[r.set] ?? 0) + 1

const n = (x: number) => x.toLocaleString('en-US')
const equal = (r: any) => String(r.verdict).startsWith('equal')
const nothing = (r: any) => r.verdict === 'made no difference'
const missed = (r: any) => !equal(r) && !nothing(r)
const ORDER = ['M', 'C', 'R', 'H', 'J']
const owners = (set: string) => set === 'C' || set === 'M'
const NAMES: Record<string, [string, string]> = {
  M: [
    'Real changes of the split between mechanisms',
    'Changes of how a subnet\u2019s mechanisms share its pay, in the 90 days up to block 9,792,492: all that the chain still records (it keeps the latest per owner and subnet). Each is sent again through dryfork on the state before it, and the epoch is compared with what mainnet paid.',
  ],
  C: [
    'Real owner changes of a setting, made again',
    'A setting an owner really changed on mainnet, sent again through dryfork on the state before it, then compared with what mainnet paid.',
  ],
  R: ['Random epochs', 'Drawn by a fixed rule before any run: the headline rate.'],
  H: ['Hard epochs', 'Picked because they are unusual: reveals, many slots, two mechanisms, older runtimes.'],
  J: ['Subnets 44, 80 and 114', 'More epochs of three of the subnets the page offers.'],
}

const group = (set: string) => {
  const of = rows.filter((r) => r.set === set)
  const good = of.filter(equal).length
  const none = of.filter(nothing).length
  const bad = of.filter(missed).length
  const entries = of.reduce((a, r) => a + (r.entries ?? 0), 0)
  const same = of.reduce((a, r) => a + (r.equal ?? 0), 0)
  const moved = of.reduce((a, r) => a + (r.moved ?? 0), 0)
  const movedSame = of.reduce((a, r) => a + (r.movedEqual ?? 0), 0)
  const figure = owners(set)
    ? `<strong>${good} of ${good + bad}</strong> changes that altered what the epoch stored equal mainnet (${of.filter((r) => equal(r) && r.epochMode !== 'null').length} in a Yuma epoch, ${of.filter((r) => equal(r) && r.epochMode === 'null').length} in a Null epoch); ${none} altered nothing`
    : `<strong>${good} of ${of.length}</strong> epochs equal`
  return { set, of, figure, run: of.length, listed: listed[set] ?? 0, bad, same, entries, moved, movedSame }
}

const groups = ORDER.map(group)
const total = groups.reduce((a, g) => a + g.listed, 0)
const run = groups.reduce((a, g) => a + g.run, 0)

const short = (h?: string) => (h ? `${h.slice(0, 10)}…` : '')
const row = (r: any) =>
  `<tr class="${missed(r) ? 'miss' : ''}"><th scope="row">${escapeText(r.row)}</th><td class="verdict">${escapeText(r.verdict)}${r.realChange ? `<br><small><code>${escapeText(r.realChange.text)}</code></small>` : ''}${r.why ? `<br><small>${escapeText(r.why)}</small>` : ''}</td><td>${r.netuid}</td><td>${n(r.block)}<br><code title="${escapeText(r.blockHash ?? '')}">${short(r.blockHash)}</code></td><td>${r.spec ?? ''}${r.epochMode === 'null' ? ' <span class="tag">Null</span>' : ''}</td><td>${r.entries === undefined ? '–' : `${n(r.equal)} / ${n(r.entries)}`}</td><td>${r.entries === undefined ? '–' : `${n(r.movedEqual)} / ${n(r.moved)}`}</td><td><code>prove --row ${escapeText(r.row)}</code></td></tr>`

const table = (g: ReturnType<typeof group>) => {
  const [title, what] = NAMES[g.set]!
  const ordered = [...g.of].sort(
    (a, b) =>
      Number(missed(b)) - Number(missed(a)) ||
      String(a.row).localeCompare(String(b.row), 'en', { numeric: true }),
  )
  return `<section><h2>${title}</h2><p>${what}</p><p class="figure">${g.run ? `${g.figure}. ${n(g.same)} of ${n(g.entries)} values are the same bytes; of those this epoch changed, ${n(g.movedSame)} of ${n(g.moved)}. ` : ''}${g.run} of ${g.listed} listed rows have run${g.bad ? `; <span class="loses">${g.bad} did not equal mainnet</span>` : ''}.</p>${
    ordered.length
      ? `<div class="scroll"><table><thead><tr><th>row</th><th>verdict</th><th>subnet</th><th>epoch block</th><th>runtime</th><th>values equal</th><th>moved equal</th><th>repeat it</th></tr></thead><tbody>${ordered.map(row).join('')}</tbody></table></div>`
      : ''
  }</section>`
}

/** what the comparison leaves out, counted from the rows themselves */
const alone = rows.filter((r) => r.outsideResultSet && !r.transactions)
const outside = new Map<string, number>()
for (const r of alone)
  for (const name of Object.keys(r.outsideResultSet)) outside.set(name, (outside.get(name) ?? 0) + 1)
const left = [...outside].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
const code = (names: readonly string[]) => names.map((x) => `<code>${escapeText(x)}</code>`).join(', ')
const compared = `<section id="compared"><h2>What is compared, and what is not</h2>
<p><strong>Compared, value by value:</strong> what the epoch decides for the subnet. For each slot ${code(RESULT_SET.slots)}; the ${code(RESULT_SET.matrices)}; the dividends paid out, ${code(RESULT_SET.payouts)}; each hotkey\u2019s stake; the miners\u2019 pay; the subnet\u2019s pots and epoch clocks.</p>
<p><strong>Not compared:</strong> the block\u2019s own records, totals of the whole chain, and the subnet\u2019s pool amounts and counters, which trades and other calls move in the same block. The fork runs the block without its transactions, so these differ. In the ${alone.length} rows that needed no transactions, ${left.length} storage names outside the list differed at least once.</p>
<details><summary>The ${left.length} names, with the rows they differed in</summary><p>${left.map(([name, k]) => `<code>${escapeText(name)}</code> ${k}`).join(' \u00b7 ')}</p></details></section>`

// the time of a row is mostly the public archive node's: it slows down whoever reads in bulk, and says so
const times = rows
  .map((r) => r.seconds)
  .filter((s) => s !== undefined)
  .sort((a, b) => a - b)
const slowed = rows.filter((r) => r.throttled > 0).length
const waiting = times.length
  ? `Half of the rows took less than ${Math.ceil(times[Math.floor(times.length / 2)]!)} seconds, the slowest ${Math.round(times.at(-1)! / 60)} minutes: in ${slowed} of the ${times.length} the public archive node asked us to slow down.`
  : ''
const newest =
  rows
    .map((r) => r.startedAt ?? '')
    .sort()
    .at(-1) ?? ''
const face = (family: string, weight: number, style: string, file: string) =>
  `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};font-display:swap;src:url(/fonts/${file}.woff2) format("woff2")}`
const near = readFileSync(new URL('../web/src/near.css', import.meta.url), 'utf8')
  .replace(/\/\*.*?\*\//gs, '')
  .replace(/\s+/g, ' ')
const css = `${face('Alegreya', 800, 'normal', 'alegreya-latin-800-normal')}${face('Alegreya', 900, 'italic', 'alegreya-latin-900-italic')}${face('Alegreya Sans', 400, 'normal', 'alegreya-sans-latin-400-normal')}${face('Alegreya Sans', 700, 'normal', 'alegreya-sans-latin-700-normal')}${face('Azeret Mono', 400, 'normal', 'azeret-mono-latin-400-normal')}${STYLE}${near}
.page{padding:20px 26px 48px;max-width:1200px}section{margin-top:30px}.figure{font-size:19px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:15px}
th,td{text-align:left;vertical-align:top;padding:5px 12px 5px 0;border-top:1px solid var(--line)}thead th{color:var(--muted);font-weight:400;border-top:0}
tbody th{font-weight:700}tr.miss{background:#fbe9e7}tr.miss .verdict{color:var(--loss);font-weight:700}
.tag{border:1px solid var(--ink);padding:0 4px;font-size:13px}.collar a{min-height:32px;display:inline-flex;align-items:center}`

/** a release that did change pay, and what mainnet paid afterwards */
function wasIt(): string {
  const e = JSON.parse(read('evidence/upgrade-502.json'))
  const n = (x: any) => x.payPerMillionDividendPoints.toFixed(2)
  const row = (name: string, [was, fork, ...then]: any[]) =>
    `<tr><td>${name}</td><td>${n(was)}</td><td>${n(fork)}</td><td>${then.map(n).join(', then ')}</td></tr>`
  return `<p><strong>A release that did change pay: v502.</strong> Two validators were paid less for the same dividends. Mainnet’s next epochs paid what the fork had computed. Run after the release, so a check and not a forecast.</p>
<table><thead><tr><th>Alpha per million dividend points</th><th>mainnet, v501</th><th>the fork, v502</th><th>mainnet, next epochs</th></tr></thead><tbody>${row('Subnet 44, slot 112', e.slot112OnSubnet44)}${row('Subnet 13, slot 77', e.slot77OnSubnet13)}</tbody></table>`
}

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dryfork: every proof row, against mainnet</title>
<meta property="og:title" content="Dryfork: every proof row, against mainnet">
<meta property="og:image" content="https://dryfork.edycu.dev/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="A blue river, mainnet, and a dashed purple dry fork: with one setting changed, half the miners’ pay goes to nobody; miner 155 falls 50%, validator 184 gains 138%.">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="../icon.svg" type="image/svg+xml">
<meta name="description" content="Past Bittensor epochs run again on a fork and compared with what mainnet stored, row by row, with the command that repeats each.">
<style>${css}</style></head><body>
<header class="collar"><a class="brand" href="../">Dryfork</a><span><strong>Proof rows</strong></span><span>${run} of ${total} listed rows run${newest ? `, the newest on ${newest.slice(0, 10)}` : ''}</span><a href="../">Try a change</a><a href="../pitch/">Pitch deck</a><a href="https://github.com/edycutjong/dryfork">Code</a></header>
<main class="page">
<h1>Does the fork give mainnet’s answer?</h1>
<p>Each row forks mainnet one block before a past epoch, lets the chain's own runtime run that epoch, and compares what it wrote with what mainnet stored, value by value. Each list was fixed, and its hash committed, before any of its own rows ran. ${waiting} A row that did not run counts as not run, never as a pass. Repeat any row with <code>npx github:edycutjong/dryfork</code> followed by the command in its last column.</p>
${compared}
${groups.map(table).join('\n')}
<section id="releases"><h2>New runtime releases, compared on a schedule</h2><p>A scheduled job looks for a new release of the chain\u2019s runtime, runs the newest epoch of subnets 114, 44 and 80 under the release before it and under the new one, and records how long that took.</p>${wasIt()}</section>
<section id="nights"><h2>The newest epochs</h2><p>A job made for every night runs the newest finished epoch of a few subnets again and compares it with mainnet. Each row says whether the timetable or a person started it. Red rows stay.</p></section>
</main><script type="module" src="/src/fresh.ts"></script></body></html>
`
mkdirSync(new URL('../web/proof/', import.meta.url), { recursive: true })
writeFileSync(new URL('../web/proof/index.html', import.meta.url), html)
console.log(`proof page: ${run} of ${total} rows, ${groups.reduce((a, g) => a + g.bad, 0)} not equal`)
