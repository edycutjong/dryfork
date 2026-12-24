import type { Proof } from './prove.ts'
import type { Report, Silent, SlotReport, Was } from './report-types.ts'
import { DUST, MOVED_PERCENT, movedFloor } from './report-types.ts'

/** A proof in words. A verdict never stands without its counts. */
export function describeProof(p: Proof): string {
  const lines = [
    `Subnet ${p.netuid}, block ${p.block}: ${p.verdict}`,
    `  compared     ${p.equal} of ${p.entries} values are the same bytes as on mainnet`,
    `  moved        ${p.movedEqual} of ${p.moved} values this epoch changed are the same bytes`,
    `  whole block  ${p.wholeBlock.equal} of ${p.wholeBlock.keys} values the fork wrote`,
  ]
  if (p.transactions) {
    const t = p.transactions
    lines.push(
      `  transactions ${t.applied} of ${t.inBlock} applied; without them ${t.differWithout} values differed`,
    )
    for (const n of t.notApplied) lines.push(`    not applied: ${n}`)
  }
  for (const d of p.differences) lines.push(`    differs: ${d.name} ${d.key}`)
  if (p.absent.length) lines.push(`  not in runtime ${p.spec}: ${p.absent.join(', ')}`)
  lines.push(`  mainnet      ${p.mainnetHash}`)
  lines.push(
    `  took         ${p.seconds.toFixed(1)} s, ${p.requests} read requests, ${p.throttled} throttled`,
  )
  return lines.join('\n')
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
export const amount = (n: number) =>
  n > 0 && n < 0.0001 ? '<0.0001' : n >= 100 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n.toFixed(4)
/** below one alpha a multiple is a big number about almost nothing, so the alpha is shown instead */
/** the pot of a run that stops early is not full: its shares can be compared, its amounts cannot */
export const potNotFull = (r: Report): boolean => r.tempo !== undefined && r.pot.blocks < r.pot.of

export const percentText = (s: Pick<SlotReport, 'pct' | 'after' | 'before'>, sharesOnly = false): string =>
  s.pct !== null && s.pct >= 1000 && s.before < 1 && !sharesOnly
    ? `+${amount(s.after - s.before)} alpha`
    : s.pct === null
      ? s.after > 0
        ? 'new'
        : '0%'
      : s.pct >= 1000
        ? `x${(1 + s.pct / 100).toFixed(1)}`
        : `${s.pct > 0 ? '+' : ''}${s.pct.toFixed(1)}%`

/** the most money first: a slot that goes from dust to a little more dust is not the news */
const byAlpha = (a: SlotReport, b: SlotReport) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before)

export const losers = (r: Report): SlotReport[] =>
  r.slots.filter((s) => s.moved && s.after < s.before).sort(byAlpha)
export const winners = (r: Report): SlotReport[] =>
  r.slots.filter((s) => s.moved && s.after > s.before).sort(byAlpha)
/** slots whose pay changes by less than the lists show; amounts nobody would notice are left out here too */
export const slightly = (r: Report, way: 'down' | 'up'): SlotReport[] =>
  r.slots.filter(
    (s) =>
      !s.moved &&
      Math.max(s.before, s.after) >= movedFloor(r) &&
      (way === 'down' ? s.before - s.after : s.after - s.before) > DUST,
  )

/** settings that act on bonds, and bonds move by one step of their average in each epoch */
export const THROUGH_BONDS: ReadonlySet<string> = new Set([
  'yuma3_enabled',
  'liquid_alpha_enabled',
  'liquid_alpha_consensus_mode',
  'alpha_values',
  'bonds_moving_avg',
  'bonds_penalty',
])
export const ONE_STEP =
  'It works through bonds, which move one step an epoch: this is the first epoch after it, not where pay settles.'
const settingName = (text: string) => /^--set[ =](\w+)=/.exec(text)?.[1] ?? ''

/** slots that lose more than a limit in percent; pay held back from the owner's own slots does not count */
export const overLimit = (r: Report, limit: number): SlotReport[] =>
  [...losers(r), ...slightly(r, 'down')].filter((s) => s.pct !== null && s.pct < -limit)

/** pots that one more block fills differently on the two sides, by a ten-thousandth or more */
export const potsMoved = (r: Pick<Report, 'fill'>): string[] => {
  if (!r.fill) return []
  const { control, changed } = r.fill
  return (Object.keys(control) as (keyof typeof control)[]).filter((p) => {
    const most = Math.max(control[p], changed[p])
    return most > 0 && Math.abs(control[p] - changed[p]) / most >= 1e-4
  })
}

const refusedNow = (r: Report): string =>
  r.send?.status === 'refused' ? ' But mainnet would refuse this call today: see "sending it".' : ''
const whatToDo = (r: Report): string => {
  if (r.kind === 'upgrade') return 'Tell them before the next release.'
  if (r.change.sender === 'root')
    return 'Only root can make this change: take these numbers to whoever decides it.'
  if (r.change.sender === null) return 'Talk to them before anybody does this.'
  return refusedNow(r).trim() || 'Tell them before you send this.'
}

/** The last line of a report is something to do. */
export function nextStep(r: Omit<Report, 'next'>): string {
  const report = r as Report
  if (r.control.misses.length)
    return `Do not act on this report: ${r.tempo ? 'the epoch it starts after' : 'its unchanged side'} does not equal mainnet. Run "npx github:edycutjong/dryfork prove" on this epoch to see which values differ.`
  if (r.change.inForce) return 'This is already in force: there is nothing to send.'
  const lost = losers(report)
  const heavy = overLimit(report, 10)
  const little = slightly(report, 'down')
  const act = whatToDo(report)
  if (heavy.length) return `${plural(heavy.length, 'slot')} would lose more than 10%. ${act}`
  if (lost.length) return `${plural(lost.length, 'slot')} would lose, none more than 10%. ${act}`
  if (little.length)
    return `${plural(little.length, 'slot')} would lose, each less than ${MOVED_PERCENT}%. ${act}`
  if (winners(report).length || slightly(report, 'up').length)
    return `No slot would lose pay in this epoch.${refusedNow(report) || (r.kind === 'upgrade' ? ' Watch the first epoch after the release all the same.' : ' Check that the gains are the ones you meant before you send it.')}`
  if (r.kind === 'upgrade')
    return potsMoved(r).length
      ? `No slot moved in this epoch, but the new runtime fills the pots differently (${potsMoved(r).join(', ')}). Watch the first epochs after the release: they will pay other amounts.`
      : 'No change: no slot moved, and the pots fill as before. Nothing to do before this release.'
  return r.change.moves === 'validators only'
    ? 'No slot moved in this epoch. This setting can only move validators and may need more epochs: run it on another epoch before you rely on it.'
    : `No slot moved in this epoch. To see one that does, try: npx github:edycutjong/dryfork what-if --netuid ${r.netuid} --split miner=33,validator=rest`
}

export function controlText(c: Report['control']): string {
  const t = c.transactions
  const counts = `${c.equal} of ${c.entries} values, ${c.movedEqual} of the ${c.moved} this epoch changed`
  if (c.misses.length) return `DIFFERS from mainnet: only ${counts} are equal`
  if (!t) return `equal to mainnet: ${counts}`
  return `equal to mainnet only with that block's own ${plural(t.inBlock, 'transaction')} (${t.applied} applied): ${counts}. ${plural(t.differWithout, 'value')} differ without them. Gain and loss are built without them`
}

/** both values, cut to the part where they begin to differ: two long lists often start alike */
const shown = (before: string | null, after: string | null): string => {
  const [a, b] = [before ?? '', after ?? '']
  let same = 0
  while (same < a.length && a[same] === b[same]) same++
  const from = same > 32 ? (same - 8) & ~1 : 0
  const cut = (v: string | null) =>
    v === null
      ? 'nothing'
      : `${from ? `(${from / 2 - 1} bytes)...` : ''}${v.slice(from, from + 40)}${v.length > from + 40 ? '...' : ''}`
  return `${cut(before)} -> ${cut(after)}`
}

/** A report in words, for a terminal. */
export function describeReport(r: Report, { max = 12 } = {}): string {
  const out: string[] = []
  const line = (label: string, text: string) => out.push(`  ${label.padEnd(12)} ${text}`)
  const down = losers(r)
  const up = winners(r)
  out.push(`Subnet ${r.netuid}${r.subnetName && ` (${r.subnetName})`}: ${r.change.text}`)
  out.push(r.notForecast, '')
  const { totals: t, pot } = r
  // a pot we did not let fill pays amounts nobody will ever see: only their proportions say something
  const partly = potNotFull(r)
  const whole = t.miners.before + t.withheld.before + t.validators.before + t.owner.before
  const share = (n: number) => `${((100 * n) / (whole || 1)).toFixed(2)}%`
  const pay = partly ? share : amount
  const unit = partly ? 'of the pay' : 'alpha'
  const pays = (w: Was) => `${pay(w.before)} -> ${pay(w.after)}`
  const slots = (title: string, list: SlotReport[]) => {
    out.push(`${title} (${list.length})`)
    for (const s of list.slice(0, max))
      out.push(
        `  slot ${String(s.uid).padStart(4)}  ${s.role.join('+').padEnd(15)} ${pay(s.before).padStart(9)} -> ${pay(s.after).padStart(9)} ${unit}  ${percentText(s, partly).padStart(8)}`,
      )
    if (list.length > max) out.push(`  and ${list.length - max} more: use --json for all of them`)
    if (!list.length) out.push('  nobody')
    out.push('')
  }
  slots('Lose', down)
  slots('Gain', up)
  const [less, more] = [slightly(r, 'down').length, slightly(r, 'up').length]
  if (less || more)
    out.push(
      `Not listed, because it is less than ${MOVED_PERCENT}%: ${plural(less, 'slot')} lose and ${more} gain.`,
    )
  out.push(
    `A slot is listed when its pay changes by ${MOVED_PERCENT}% or more and is at least ${partly ? `${Number(movedFloor(r).toPrecision(2))} alpha, as much of 0.001 as this pot is of a full one` : '0.001 alpha'}. Pay is what the chain assigned to the slot.`,
    '',
  )
  line('miners', `${pays(t.miners)} ${unit}`)
  if (t.withheld.before || t.withheld.after)
    line('held back', `${pays(t.withheld)} ${unit}, aimed at the owner's own slots`)
  line(
    'validators',
    `${pays(t.validators)} ${unit}, of which ${pays(t.outside)} to hotkeys without a slot here`,
  )
  line("owner's cut", `${pays(t.owner)} ${unit}`)
  if (t.neverPaidPercent && t.neverPaidPercent >= 0.01)
    line('never paid', `${t.neverPaidPercent.toFixed(2)}% of the output reached no pot`)
  out.push('')
  const how =
    r.epochMode.control === r.epochMode.changed
      ? r.epochMode.control
      : `${r.epochMode.control} -> ${r.epochMode.changed}`
  if (r.tempo) {
    line(
      'mode',
      `tempo: ${plural(pot.blocks, 'block')} built after the epoch in block ${r.tempo.startedAfter}, with nobody's transactions, then the next epoch${r.tempo.early ? ' before its time' : ''} (${how})`,
    )
    line(
      'pot',
      `${pot.blocks} of ${pot.of} blocks${partly ? '. Compare shares, not amounts: 100% is what the unchanged side paid' : ''}`,
    )
    const quiet = (s: Silent) =>
      s.validators
        ? `${plural(s.validators, 'validator')}, ${s.stakePercent.toFixed(2)}% of the stake`
        : 'nobody'
    line(
      'gone quiet',
      `nobody sends new weights on a fork. Stopped counting since that epoch: without the change ${quiet(r.tempo.silent.control)}; with it ${quiet(r.tempo.silent.changed)}`,
    )
  } else {
    line('mode', `rewind: this epoch, run again (${how})`)
    line(
      'pot',
      `mainnet's own ${pot.blocks} blocks${pot.blocks < pot.of ? `, fewer than a tempo of ${pot.of}` : ''}${pot.dividedAgain ? ", divided again by the new split: this one step is dryfork's own rule, the epoch after it is the chain's" : ''}`,
    )
  }
  if (pot.split)
    line(
      'split',
      Object.entries(pot.split)
        .filter(([, w]) => w.before || w.after)
        .map(([p, w]) => `${p} ${w.before.toFixed(1)}% -> ${w.after.toFixed(1)}%`)
        .join(', '),
    )
  if (r.fill) {
    const { control, changed } = r.fill
    const text = (Object.keys(control) as (keyof typeof control)[])
      .filter((p) => control[p] || changed[p])
      .map((p) => `${p} ${amount(control[p])} -> ${amount(changed[p])}`)
      .join(', ')
    line('one block', `adds to the pots, in alpha: ${text}`)
  }
  if (r.upgradedTo) line('migrations', r.upgradedTo.migrations)
  line(
    'runtime',
    `${r.runtime.spec}${r.upgradedTo ? ` -> ${r.upgradedTo.spec}` : ''}, sha256 ${(r.upgradedTo ?? r.runtime).sha256}`,
  )
  if (r.tempo) {
    line('unchanged', 'no mainnet check in this mode')
    line('last epoch', `block ${r.tempo.startedAfter}, run again: ${controlText(r.control)}`)
  } else line('unchanged', controlText(r.control))
  line('changed', r.change.realCase.text)
  if (THROUGH_BONDS.has(settingName(r.change.text))) line('one epoch', ONE_STEP)
  line('edits we made', r.edits.length ? '' : 'none')
  for (const e of r.edits) out.push(`    [${e.branch}] ${e.label}: ${e.name} ${shown(e.before, e.after)}`)
  if (r.send) line('sending it', r.send.text)
  else if (r.change.sender === 'root') line('sending it', 'an owner cannot send this: only root can')
  line('took', `${r.timing.seconds.toFixed(1)} s, ${plural(r.timing.requests, 'read request')}`)
  out.push('', `Next: ${r.next}`)
  return out.join('\n')
}
