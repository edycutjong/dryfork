import {
  amount,
  controlText,
  losers,
  ONE_STEP,
  percentText,
  potNotFull,
  slightly,
  THROUGH_BONDS,
  winners,
} from '../report.ts'
import type { Report, SlotReport } from '../report-types.ts'
import { MOVED_ALPHA, MOVED_PERCENT } from '../report-types.ts'
import { ss58 } from './ss58.ts'
import { escapeText } from './text.ts'

/** The parts of a report as markup, for the page and for the one-file report alike. No script is needed to read them. */

// a report can come from a file, where a type is only a promise: Number() lets no text through into the markup
const n = (x: number) => Number(x).toLocaleString('en-US')
const plural = (k: number, word: string) => `${n(k)} ${word}${k === 1 ? '' : 's'}`
const pct = (s: SlotReport, sharesOnly: boolean) =>
  percentText(s, sharesOnly).replace('-', '−').replace(/^x/, '×').replace(' alpha', '<small>alpha</small>')
/** nothing is written as 0, not as a row of zeros */
const paid = (x: number) => (x === 0 ? '0' : amount(x))
const signed = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${amount(Math.abs(x))}`

export const command = (r: Report) => {
  const run = 'npx github:edycutjong/dryfork'
  if (r.kind !== 'upgrade') {
    // weights came from a file and the command takes a file: what a file says never becomes part of a shell line
    const change = r.change.kind === 'weights' ? '--weights weights.json' : r.change.text
    return `${run} what-if --netuid ${r.netuid} --block ${r.epochBlock} ${change}`
  }
  return r.upgradedTo?.source === 'file'
    ? `${run} upgrade --netuid ${r.netuid} --wasm your-build.wasm${r.upgradedTo.migrations === 'skipped' ? ' --no-migrations' : ''}`
    : `${run} upgrade --netuid ${r.netuid} --from v${r.runtime.spec} --to v${r.upgradedTo?.spec}`
}

const STORED: Record<string, string> = {
  incentive: 'incentive',
  consensus: 'consensus',
  consensusByMechanism: 'consensus by mechanism',
  dividends: 'dividends',
  validatorTrust: 'validator trust',
  stakeWeight: 'stake weight',
  validatorPermit: 'validator permit',
  active: 'active',
}
const value = (v: number | boolean | null) =>
  v === null ? '–' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : n(v)

function opened(s: SlotReport): string {
  const rows = (values: SlotReport['values'], prefix = '') =>
    Object.entries(values)
      .map(
        ([k, v]) =>
          `<tr${v.before !== v.after ? ' class="differs"' : ''}><th>${prefix}${STORED[k] ?? escapeText(k)}</th><td>${value(v.before)}</td><td>${value(v.after)}</td></tr>`,
      )
      .join('')
  const sources = (
    [
      ['miner', 'for its work as a miner'],
      ['own', 'on its own stake'],
      ['root', 'on root stake'],
      ['take', 'its take from others'],
    ] as const
  )
    .filter(([k]) => s.parts[k].before || s.parts[k].after)
    .map(
      ([k, label]) =>
        `<tr${s.parts[k].before !== s.parts[k].after ? ' class="differs"' : ''}><th>${label}</th><td>${amount(s.parts[k].before)}</td><td>${amount(s.parts[k].after)}</td></tr>`,
    )
    .join('')
  const same = [s.values, ...s.mech.map((m) => m.values)].every((v) =>
    Object.values(v).every((x) => x.before === x.after),
  )
  const why =
    same && s.moved
      ? '<p class="why">The stored scores are the same on both sides: the pay differs because the amount shared out does.</p>'
      : ''
  const mechs = s.mech
    .map(
      (m) =>
        `<tr><th>miner pay, mechanism ${Number(m.id)}</th><td>${amount(m.before)}</td><td>${amount(m.after)}</td></tr>${rows(m.values, s.mech.length > 1 ? `m${Number(m.id)} ` : '')}`,
    )
    .join('')
  return `<div class="opened"><p class="hotkey">hotkey <code>${escapeText(ss58(s.hotkey))}</code></p>${why}<table><thead><tr><th>pay, by source (alpha)</th><th>unchanged</th><th>changed</th></tr></thead><tbody>${sources}</tbody></table><table><thead><tr><th>stored on chain</th><th>unchanged</th><th>changed</th></tr></thead><tbody>${rows(s.values)}${mechs}</tbody></table></div>`
}

const shortRole = (role: SlotReport['role']) =>
  role.length > 1 ? role.map((x) => (x === 'validator' ? 'val.' : x)).join(', ') : (role[0] ?? '')

function slotRow(s: SlotReport, max: number, sharesOnly: boolean): string {
  const d = s.after - s.before
  const width = Math.max(3, Math.round((Math.abs(d) / (max || 1)) * 100))
  const way = d < 0 ? 'loses' : 'gains'
  return `<details class="slot ${way}" data-uid="${Number(s.uid)}" data-hotkey="${escapeText(ss58(s.hotkey))}"><summary><span class="num">${Number(s.uid)}</span><span class="role" title="${escapeText(s.role.join(', '))}">${escapeText(shortRole(s.role))}</span><span class="amt">${paid(s.before)}</span><span class="bar" aria-hidden="true"><i style="width:${width}%"></i></span><span class="amt">${paid(s.after)}</span><span class="pct">${pct(s, sharesOnly)}</span></summary>${opened(s)}</details>`
}

const HEAD =
  '<div class="slot-head" aria-hidden="true"><span>UID</span><span>role</span><span class="amt">before</span><span></span><span class="amt">after</span><span class="pct">change</span></div>'

function list(
  title: string,
  cls: string,
  slots: SlotReport[],
  max: number,
  limit: number,
  sharesOnly: boolean,
): string {
  const first = slots.slice(0, limit)
  const more = slots.slice(limit)
  const body = slots.length
    ? `${HEAD}${first.map((s) => slotRow(s, max, sharesOnly)).join('')}${
        more.length
          ? `<details class="more"><summary>${plural(more.length, 'more slot')}</summary>${more.map((s) => slotRow(s, max, sharesOnly)).join('')}</details>`
          : ''
      }`
    : '<p class="none">Nobody.</p>'
  const hint = slots.length ? '<p class="why">Open a row to see what the chain stored.</p>' : ''
  return `<section class="bank ${cls}" aria-label="${title}"><h2>${title} <small>${slots.length}</small></h2>${hint}${body}</section>`
}

/** Who shares what, when a change moves the pots or sends pay to nobody. Root's part explains validators' odd jumps. */
function pots(r: Report): string {
  const t = r.totals
  const line = (w: { before: number; after: number }) =>
    `<strong>${Math.abs(w.after - w.before) < MOVED_ALPHA ? paid(w.before) : `${paid(w.before)} → ${paid(w.after)}`}</strong>`
  if ([t.miners, t.validators, t.owner].every((w) => Math.abs(w.after - w.before) < MOVED_ALPHA)) return ''
  const root = { before: r.pot.control.root, after: r.pot.changed.root }
  const never = neverPaid(r)
  const cells = [
    `miners ${line(t.miners)}`,
    ...(t.withheld.before || t.withheld.after ? [`nobody ${line(t.withheld)}`] : []),
    `validators ${line(t.validators)}`,
    `owner ${line(t.owner)}`,
    ...(never >= MOVED_ALPHA
      ? [
          `never paid <strong>${paid(never)}</strong>, ${Number((t.neverPaidPercent ?? 0).toFixed(1))}% of the output`,
        ]
      : []),
  ]
  const parents =
    t.outside.before >= MOVED_ALPHA || t.outside.after >= MOVED_ALPHA
      ? `Of the validators’ part, ${line(t.outside)} goes to parent hotkeys without a slot here, so the lists here cannot show it. ${line(root)} is for root stake.`
      : `Of the validators’ part, ${line(root)} is for root stake.`
  return `<p class="pots">Alpha in this epoch: ${cells.map((c) => `<span>${c}</span>`).join('')}</p><p class="tail">${parents}${rootFirst(r)}</p>`
}

/** what the subnet's own split burns or recycles, or root's part when the chain recycles it: it reaches no pot */
function neverPaid(r: Report): number {
  const t = r.totals
  const part = (t.neverPaidPercent ?? 0) / 100
  const given = t.miners.before + t.withheld.before + t.validators.before + t.owner.before
  return part > 0 && part < 1 ? (given * part) / (1 - part) : 0
}

/** Why a validator's pay can jump much further than the validators' pot: root's part comes off the top. */
function rootFirst(r: Report): string {
  const [was, now] = [r.pot.control, r.pot.changed]
  const times = now.validator / was.validator
  if (r.change.kind !== 'split' || !(times >= 5 || times <= 0.2)) return ''
  if (Math.abs(was.root - now.root) >= MOVED_ALPHA) return ''
  return ` Root is paid first, the same on both sides. What is left for stake on the subnet itself goes from <strong>${paid(was.validator)} to ${paid(now.validator)}</strong>, and that is why a validator paid for its own stake moves so far.`
}

export function banks(r: Report, { limit = 8 } = {}): string {
  const up = winners(r)
  const down = losers(r)
  const max = Math.max(0, ...[...up, ...down].map((s) => Math.abs(s.after - s.before)))
  const sharesOnly = potNotFull(r)
  const less = slightly(r, 'down').length
  const more = slightly(r, 'up').length
  const tail =
    less || more
      ? `<p class="tail">Not listed, because it is less than ${MOVED_PERCENT}%: ${plural(less, 'slot')} lose and ${n(more)} gain.</p>`
      : ''
  const times = [...up, ...down].some((s) => pct(s, sharesOnly).includes('×'))
    ? '<p class="tail">×12 means 12 times as much as before.</p>'
    : ''
  return `${pots(r)}${list('Gain', 'gain', up, max, limit, sharesOnly)}${list('Lose', 'loss', down, max, limit, sharesOnly)}${tail}${times}`
}

/** A change that moves nobody is still an answer; it says so in one plain sentence. */
export const noMove = (r: Report): string =>
  winners(r).length || losers(r).length
    ? ''
    : r.change.inForce
      ? 'This is already in force on this subnet, so sending it changes nothing.'
      : `This change moves no slot by ${MOVED_PERCENT}% or more in this epoch.`

/** a sentence of the report as it is printed: block numbers with their commas, and a curved apostrophe */
const prose = (s: string) =>
  escapeText(
    s
      .replace(/(?<=\bblock )\d{4,}\b|\b\d{4,}(?= blocks\b)/g, (x) => n(Number(x)))
      .replace(/(?<=[a-z])'(?=[a-z\s])/g, '’'),
  )

export function trust(r: Report): string {
  const control = controlText(r.control)
  const bad = r.control.misses.length > 0
  const t = r.totals
  const held =
    t.withheld.before || t.withheld.after
      ? `held back from the owner's own slots ${amount(t.withheld.before)} → ${amount(t.withheld.after)}, `
      : ''
  const pot = `${r.pot.dividedAgain ? "mainnet's own, divided again by the new split" : "mainnet's own"}: ${n(r.pot.blocks)} of ${n(r.pot.of)} blocks${r.pot.dividedAgain ? ". That one step is dryfork's own rule; the epoch after it is run by the chain's code" : ''}`
  const edits = r.edits.length
    ? `<ul>${r.edits.map((e) => `<li>${escapeText(e.label)} <code>${escapeText(e.name)}</code> <small>(${escapeText(e.branch)})</small></li>`).join('')}</ul>`
    : '<p>none besides the change</p>'
  const send = r.send
    ? r.send.text
    : r.change.sender === 'root'
      ? 'An owner cannot send this: only root can.'
      : ''
  return `<section class="trust" aria-label="Can you trust it?">
<h2>Can you trust it?</h2>
<h3>Unchanged fork against mainnet</h3><p class="check${bad ? ' bad' : ''}">${prose(control)}</p>
<h3>The same epoch with your change</h3><p>Run on the same fork, by the same released runtime. Mainnet never ran it, so there is nothing to compare this side with. ${prose(r.change.realCase.text)}</p>
<h3>Pay shared out</h3><p>${prose(pot)}</p>
${send ? `<h3>Sending it</h3><p>${prose(send)}</p>` : ''}
<details class="more"><summary>Edits, what is not listed, and the runtime’s hash</summary>
<h3>Edits we made to the state</h3>${edits}
<h3>Not on the lists</h3><p>${held}parent hotkeys without a slot here ${amount(t.outside.before)} → ${amount(t.outside.after)}, owner’s cut ${amount(t.owner.before)} → ${amount(t.owner.after)} alpha.</p>
<h3>Runtime</h3><p>Bittensor's own, spec ${Number(r.runtime.spec)}<br><code class="hash">sha256 ${escapeText(r.runtime.sha256)}</code></p>
</details>
</section>`
}

/** percent without its sign: the sentence says which way it goes */
const size = (p: number) => `${Math.abs(p) >= 100 ? Math.round(Math.abs(p)) : Math.abs(p).toFixed(1)}%`

/** "3 miners and 7 validators": who they are, when every one of them is one or the other */
function who(list: SlotReport[]): string {
  const validators = list.filter((s) => s.role.includes('validator')).length
  const miners = list.filter((s) => !s.role.includes('validator') && s.role.includes('miner')).length
  if (miners + validators < list.length) return plural(list.length, 'slot')
  return [miners && plural(miners, 'miner'), validators && plural(validators, 'validator')]
    .filter(Boolean)
    .join(' and ')
}

/** why nobody gets it: the chain does not pay miners' alpha to an owner's own slots */
function heldBack(r: Report, alpha: string): string {
  const own = r.slots.filter((s) => (s.withheld?.after ?? 0) - (s.withheld?.before ?? 0) >= MOVED_ALPHA)
  if (!own.length || !own.every((s) => s.role.includes('owner'))) return `${alpha}.`
  // with two mechanisms the reason can be read off the scores: all of one mechanism's pay follows a single score
  const scored = r.slots[0]!.mech.map((_, i) =>
    r.slots.filter((s) => Number(s.mech[i]?.values.incentive?.after ?? 0) > 0),
  )
  const [at, more] = scored.flatMap((slots, i) => (slots.includes(own[0]!) ? [i] : []))
  if (own.length === 1 && scored.length === 2 && more === undefined && scored[at!]?.length === 1)
    return `${alpha} goes to the ${at ? 'second' : 'first'} competition, where the only miner with a score is the owner\u2019s own slot ${Number(own[0]!.uid)}: the chain burns or recycles it.`
  const where = own.length === 1 ? `slot ${Number(own[0]!.uid)}` : 'slots'
  return `${alpha} falls to the owner\u2019s own ${where}, and the chain burns or recycles it.`
}

/** the shares of a stored split between mechanisms, as whole numbers */
const sharesOf = (hex: string | null | undefined): number[] =>
  hex
    ?.slice(4)
    .match(/.{4}/g)
    ?.map((x) => Number.parseInt(x.slice(2) + x.slice(0, 2), 16)) ?? []
const splitBefore = (r: Report) => r.change.wrote.find((e) => e.name.endsWith('.MechanismEmissionSplit'))

/**
 * Why one validator gains while the others lose, when a competition that had no share gets one. The chain adds up the
 * dividends of all competitions by their shares, so what the new one gave each validator follows from the stored sums.
 */
function onlyEarner(r: Report, gains: SlotReport[]): string {
  const entry = splitBefore(r)
  const [was, now] = [sharesOf(entry?.before), sharesOf(entry?.after)]
  const at = was.indexOf(0)
  if (gains.length !== 1 || was.length !== 2 || now.length !== 2 || at < 0 || !now[at]) return ''
  const whole = now[0]! + now[1]!
  const fromNew = (s: SlotReport) => {
    const d = s.values.dividends
    return ((Number(d?.after ?? 0) - (Number(d?.before ?? 0) * now[1 - at]!) / whole) * whole) / now[at]!
  }
  const earns = r.slots.filter((s) => fromNew(s) > 65_535 / 1000)
  if (earns.length !== 1 || earns[0] !== gains[0] || fromNew(gains[0]!) < 65_535 * 0.99) return ''
  return ` Validator ${Number(gains[0]!.uid)} gains because it alone earns dividends there.`
}

/** The outcome in one line, in words a non-expert knows: who loses, how much. */
export function outcome(r: Report): string {
  if (r.control.misses.length) return escapeText(r.next)
  const none = noMove(r)
  if (none) return escapeText(none)
  const down = losers(r)
  const up = winners(r)
  const worst = [...down].sort((a, b) => a.before - a.after - (b.before - b.after)).at(-1)
  const best = [...up].sort((a, b) => a.after - a.before - (b.after - b.before)).at(-1)
  const same = down.length > 1 && down.every((s) => Math.abs((s.pct ?? 0) - (down[0]!.pct ?? 0)) < 0.05)
  const miners = same && down.every((s) => s.role.includes('miner') && s.role.length === 1)
  if (miners)
    return `<span class="loses">All ${down.length} paid miners lose ${size(down[0]!.pct ?? 0)}.</span>${up.length ? ` <span class="gains">${plural(up.length, 'validator')} gain${up.length === 1 ? 's' : ''}.</span>` : ''}${best ? ` <span class="alpha">Most alpha gained: slot ${Number(best.uid)}${best.role.includes('owner') ? ", the owner's own" : ''}, ${amount(best.before)} → ${amount(best.after)} alpha.</span>` : ''}`
  const nobody = r.totals.withheld.after - r.totals.withheld.before
  const forMiners = r.totals.miners.before + r.totals.withheld.before
  const lost = nobody >= forMiners / 100 && nobody >= MOVED_ALPHA
  const part = Math.round((nobody / forMiners) * 100)
  const much =
    r.totals.withheld.before >= MOVED_ALPHA ? `${part}% more of` : part === 50 ? 'Half' : `${part}% of`
  // one winner is news by its size; the size of a gain from almost nothing is not
  const only = up.length === 1 && up[0]!.before >= 1 ? ` ${size(up[0]!.pct ?? 0)}` : ''
  // what is lost to everybody comes first: no slot has it, so no list below would show it
  if (worst) {
    const loses = `<span class="loses">${who(down)} lose${down.length === 1 ? 's' : ''}${lost ? '' : ' pay'}</span>`
    const gains = up.length
      ? `, <span class="gains">${who(up)} gain${up.length === 1 ? 's' : ''}${only}</span>`
      : ''
    if (lost)
      return `<span class="nobody">${much} the miners\u2019 pay goes to nobody.</span> <span class="who">${loses}${gains}.</span> <span class="alpha">${heldBack(r, `${amount(nobody)} of ${amount(forMiners)} alpha`)}${onlyEarner(r, up)}</span>`
    return `${loses}${gains}. <span class="alpha">Most alpha lost: slot ${Number(worst.uid)}, ${amount(worst.before)} → ${amount(worst.after)} (−${size(worst.pct ?? 0)}).</span>`
  }
  return `<span class="gains">${who(up)} gain${up.length === 1 ? 's' : ''} pay, nobody loses.</span>${best ? ` <span class="alpha">Most alpha gained: slot ${Number(best.uid)}, ${signed(best.after - best.before)} alpha.</span>` : ''}`
}

/** What was changed, in a sentence. A setting that works through bonds gets a second one. */
export function plainChange(r: Report): string {
  const c = r.change
  const value = c.text.replace(/^--\S+\s+/, '')
  if (c.kind === 'runtime')
    return r.upgradedTo?.source === 'file'
      ? `A runtime build of your own (version ${r.upgradedTo.spec}), not a release, replaces v${r.runtime.spec}.`
      : `Bittensor's runtime moves from v${r.runtime.spec} to v${r.upgradedTo?.spec}.`
  if (c.kind === 'split' && r.pot.split) {
    const names: Record<string, string> = {
      miner: 'miners',
      validator: 'validators',
      owner: 'the owner',
      burn: 'burned',
      recycle: 'recycled',
    }
    const parts = Object.entries(r.pot.split)
      .filter(([, w]) => w.before > 0.05 || w.after > 0.05)
      .sort((a, b) => b[1].before - a[1].before)
      .map(([p, w]) => {
        const [x, y] = [Number(w.before.toFixed(1)), Number(w.after.toFixed(1))]
        return x === y
          ? `${names[p] ?? p} stay${p === 'miner' || p === 'validator' ? '' : 's'} at ${y}%`
          : `${names[p] ?? p} ${x}% → ${y}%`
      })
    return `The subnet's output is divided differently: ${parts.join(', ')}.`
  }
  if (c.kind === 'silence') return `The validator in slot ${value} stops setting weights.`
  if (c.kind === 'stake') {
    const [slot, tao] = value.split('=')
    return `The stake of slot ${slot} changes by ${tao} TAO.`
  }
  if (c.kind === 'weights') return 'Validators set the weights you gave.'
  const [name, to] = value.split('=')
  if (name === 'epoch_consensus')
    return to === 'null'
      ? 'The consensus mode becomes Null instead of Yuma.'
      : 'The consensus mode becomes Yuma instead of Null.'
  if (name === 'mechanism_split') {
    const shares = (hex: string | null | undefined) => {
      const parts = sharesOf(hex)
      const all = parts.reduce((x, y) => x + y, 0)
      return all ? parts.map((x) => Math.round((x / all) * 100)).join('/') : ''
    }
    const wrote = splitBefore(r)
    const [was, now] = [shares(wrote?.before), shares(wrote?.after)]
    if (now)
      return `If the subnet\u2019s competitions, its mechanisms, shared the output ${now} instead of ${was || 'equally'}:`
  }
  const said = name === 'yuma3_enabled' ? `Yuma3 is turned ${to}.` : `The setting ${name} becomes ${to}.`
  return THROUGH_BONDS.has(name!) ? `${said} ${ONE_STEP}` : said
}

export const nextLine = (r: Report) => `<p class="next"><strong>Next:</strong> ${escapeText(r.next)}</p>`

export const repeat = (r: Report) =>
  `<p class="repeat">Repeat it yourself: <code>${escapeText(command(r))}</code></p>`

export const collar = (r: Report) =>
  `<header class="collar"><span class="brand">Dryfork</span><span><strong>Subnet ${Number(r.netuid)}</strong>${r.subnetName ? ` <span class="name">${escapeText(r.subnetName)}</span>` : ''}</span><span>epoch <strong>${n(r.epochBlock)}</strong></span><span>runtime <strong>v${Number(r.runtime.spec)}</strong></span></header>`

export { controlText }
