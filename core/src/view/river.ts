import { percentText, potNotFull } from '../report.ts'
import type { Report, SlotReport } from '../report-types.ts'
import { DUST, movedFloor } from '../report-types.ts'
import { escapeText } from './text.ts'

/**
 * One river for mainnet, one dry fork for the change. Each thread is one paid slot, as wide as its pay, in the same
 * order on both courses. Contour lines are scenery and carry no data.
 */

type Pt = readonly [number, number]
export interface Thread {
  uid: number | 'withheld' | 'rest' | 'more'
  before: number
  after: number
  slot?: SlotReport
}

const MOST_THREADS = 36

/** paid on either side, largest on mainnet first; the long tail becomes one thread so that nothing is left out */
export function threads(r: Report): Thread[] {
  const floor = Math.min(movedFloor(r), 0.001)
  const paid: Thread[] = r.slots
    .filter((s) => Math.max(s.before, s.after) > DUST)
    .map((s) => ({ uid: s.uid, before: s.before, after: s.after, slot: s }))
    .sort((a, b) => b.before - a.before || b.after - a.after)
  const shown = paid.filter((t) => Math.max(t.before, t.after) >= floor).slice(0, MOST_THREADS)
  const rest = paid.filter((t) => !shown.includes(t))
  if (rest.length)
    shown.push({
      uid: 'rest',
      before: rest.reduce((n, t) => n + t.before, 0),
      after: rest.reduce((n, t) => n + t.after, 0),
    })
  const { before, after } = r.totals.withheld
  if (before > DUST || after > DUST) shown.push({ uid: 'withheld', before, after })
  return shown
}

/** Catmull-Rom through the points, t from 0 to 1 */
const at = (p: readonly Pt[], t: number): Pt => {
  const n = p.length - 1
  const i = Math.min(n - 1, Math.floor(t * n))
  const u = t * n - i
  const q = (k: number) => p[Math.max(0, Math.min(n, k))]!
  const axis = (a: 0 | 1) => {
    const [w, x, y, z] = [q(i - 1)[a], q(i)[a], q(i + 1)[a], q(i + 2)[a]]
    return (
      0.5 * (2 * x + (y - w) * u + (2 * w - 5 * x + 4 * y - z) * u * u + (3 * x - w - 3 * y + z) * u * u * u)
    )
  }
  return [axis(0), axis(1)]
}
const sample = (p: readonly Pt[], n: number) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n
    const a = at(p, Math.max(0, t - 0.02))
    const b = at(p, Math.min(1, t + 0.02))
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    return { p: at(p, t), n: [-(b[1] - a[1]) / l, (b[0] - a[0]) / l] as Pt, t }
  })

export interface Shape {
  w: number
  h: number
  /** water width of mainnet's whole pay at the source */
  water: number
  trunk: Pt[]
  main: Pt[]
  dry: Pt[]
  /** how far the threads spread at the mouth, at most */
  spread: number
  /** how many slots are named at the mouth: on mainnet's course, and on the fork's, where each name has a percentage */
  labels: number
  forkLabels?: number
  /** how fine the contour lines are traced, in pixels */
  grid?: number
  /** `same`: under mainnet's course, where the unchanged fork is named while it is compared */
  names: { main: Pt; dry: Pt; same: Pt; size: number } | null
}

export const WIDE: Shape = {
  w: 1124,
  h: 466,
  water: 68,
  trunk: [
    [-30, 108],
    [40, 122],
    [120, 88],
    [210, 112],
    [300, 178],
  ],
  main: [
    [300, 178],
    [392, 226],
    [500, 208],
    [640, 162],
    [780, 134],
    [916, 120],
  ],
  dry: [
    [300, 178],
    [330, 250],
    [405, 330],
    [500, 362],
    [650, 356],
    [780, 340],
    [916, 318],
  ],
  spread: 162,
  labels: 9,
  forkLabels: 6,
  names: { main: [476, 108], dry: [64, 418], same: [470, 306], size: 36 },
}

export const NARROW: Shape = {
  w: 390,
  h: 330,
  water: 44,
  trunk: [
    [-20, 74],
    [40, 84],
    [88, 70],
    [120, 116],
  ],
  main: [
    [120, 116],
    [170, 142],
    [240, 112],
    [310, 96],
    [410, 66],
  ],
  dry: [
    [120, 116],
    [132, 190],
    [190, 232],
    [280, 224],
    [410, 208],
  ],
  spread: 92,
  labels: 0,
  names: { main: [236, 38], dry: [180, 316], same: [150, 218], size: 24 },
}

const f1 = (n: number) => n.toFixed(1)

/** contour lines around the water, by marching squares; deterministic for a given shape and subnet */
function contours(shape: Shape, seed: number): string {
  const pts = [...sample(shape.trunk, 30), ...sample(shape.main, 40), ...sample(shape.dry, 40)].map(
    (s) => s.p,
  )
  const height = (x: number, y: number) => {
    let s = 0
    for (const p of pts) s += Math.exp(-Math.hypot(p[0] - x, p[1] - y) / 26)
    const d = -26 * Math.log(s + 1e-12)
    return (
      d * 0.9 +
      36 * Math.sin(x / 104 + 1.2 * Math.sin(y / 91) + seed) +
      29 * Math.sin(y / 67 + x / 180) +
      13 * Math.sin((x - y) / 57)
    )
  }
  const g = shape.grid ?? (shape.w > 600 ? 10 : 8)
  const nx = Math.ceil(shape.w / g) + 2
  const ny = Math.ceil(shape.h / g) + 2
  const field = Array.from({ length: ny }, (_, j) =>
    Array.from({ length: nx }, (_, i) => height(i * g, j * g)),
  )
  let out = ''
  for (let level = -20, k = 0; level < 520; level += 22, k++) {
    let d = ''
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const v = [field[j]![i]!, field[j]![i + 1]!, field[j + 1]![i + 1]!, field[j + 1]![i]!]
        const c = [
          [i, j],
          [i + 1, j],
          [i + 1, j + 1],
          [i, j + 1],
        ]
        const q: string[] = []
        for (let e = 0; e < 4; e++) {
          const a = v[e]!
          const b = v[(e + 1) % 4]!
          if (a < level !== b < level) {
            const u = (level - a) / (b - a)
            const p = c[e]!
            const r = c[(e + 1) % 4]!
            q.push(`${f1((p[0]! + (r[0]! - p[0]!) * u) * g)},${f1((p[1]! + (r[1]! - p[1]!) * u) * g)}`)
          }
        }
        for (let e = 0; e + 1 < q.length; e += 2) d += `M${q[e]}L${q[e + 1]}`
      }
    if (d) out += `<path d="${d}" stroke-width="${k % 5 === 4 ? 1.5 : 0.7}"/>`
  }
  return `<g class="contours" aria-hidden="true">${out}</g>`
}

interface Drawn {
  t: Thread
  d: string
  width: number
  end: Pt
}

/** `spring`: where on its path a course comes to light, all threads in one bundle, before each takes its own lane */
function course(
  path: Pt[],
  list: Thread[],
  widths: number[],
  shape: Shape,
  fan: boolean,
  spring?: number,
): Drawn[] {
  const s = sample(path, 72)
  const sum = widths.reduce((a, b) => a + b, 0)
  const last = list.length - 1
  const gap = Math.min(13, shape.spread / Math.max(1, list.length))
  let c = -sum / 2
  return list.map((t, i) => {
    const w = widths[i]!
    const mid = c + w / 2
    c += w
    let d = ''
    let end: Pt = [0, 0]
    for (const q of s) {
      if (spring !== undefined && q.t < spring) continue
      const spread = fan ? Math.max(0, (q.t - 0.3) / 0.7) ** 1.35 : 0
      const u = spring === undefined ? 1 : Math.max(0, Math.min(1, (q.t - spring) / 0.17))
      const off =
        mid * (0.12 + 0.88 * u * u * (3 - 2 * u)) +
        (i - last / 2) * gap * spread +
        Math.sin(q.t * 11 + i * 1.9) * 3 * spread
      end = [q.p[0] + q.n[0] * off, q.p[1] + q.n[1] * off]
      d += `${d ? 'L' : 'M'}${f1(end[0])} ${f1(end[1])}`
    }
    return { t, d, width: Math.max(1.4, w - 0.9), end }
  })
}

const DASH = '40 7 6 7 6 7 6 7'
const name = (t: Thread) =>
  t.uid === 'withheld'
    ? 'to nobody'
    : t.uid === 'rest'
      ? 'the rest'
      : `${t.slot?.role.includes('validator') ? 'validator' : t.slot?.role.includes('miner') ? 'miner' : 'slot'} ${t.uid}`
const tip = (t: Thread, pct: string) =>
  `<title>${name(t)}: ${t.before.toFixed(4)} → ${t.after.toFixed(4)} alpha (${pct})</title>`
const change = (t: Thread, sharesOnly: boolean) =>
  percentText(
    { ...t, pct: t.before > 0 ? ((t.after - t.before) / t.before) * 100 : null },
    sharesOnly,
  ).replace(/^x/, '×')

/** a percentage on the map is read in passing: from 10% on it is a whole number, as in the headline; 99.6% is not all. An
 * amount stands without its unit, which the legend gives */
const whole = (pct: string) =>
  pct.replace(/\d{2,}\.\d+(?=%)/, (x) => (Number(x) > 99 && Number(x) < 100 ? x : `${Math.round(Number(x))}`))

/**
 * labels for the threads that matter, pushed apart so that none covers another: on mainnet's course the largest, on the
 * fork's the ones that changed most (the biggest winner was often a slot that had been paid very little). What the
 * chain holds back is always named, with its amount: unnamed, it reads as a second river
 */
function labels(
  drawn: Drawn[],
  shape: Shape,
  side: 'main' | 'dry',
  floor: number,
  ceil: number,
  sharesOnly: boolean,
  equals = false,
  slots: SlotReport[] = [],
): string {
  const live = drawn.filter((d) => d.t.uid !== 'rest' && (side === 'main' ? d.t.before : d.t.after) > DUST)
  const held = live.filter((d) => d.t.uid === 'withheld')
  const weight = (t: Thread) => (side === 'main' ? t.before : Math.abs(t.after - t.before))
  const chosen = [
    ...live
      .filter((d) => d.t.uid !== 'withheld')
      .sort((a, b) => weight(b.t) - weight(a.t))
      .slice(0, (side === 'dry' ? (shape.forkLabels ?? shape.labels) : shape.labels) - held.length),
    ...held,
  ].sort((a, b) => a.end[1] - b.end[1])
  // the slots that moved and have no room for a name are counted, so that the names add up to the headline
  const unnamed = slots.filter((s) => s.moved && !chosen.some((d) => d.t.uid === s.uid))
  const lose = unnamed.filter((s) => s.after < s.before).length
  const last = chosen.findLastIndex((d) => d.t.uid !== 'withheld')
  if (unnamed.length && last >= 0)
    chosen.splice(last + 1, 0, {
      t: { uid: 'more', before: 0, after: 0 },
      d: '',
      width: 0,
      end: chosen[last]!.end,
    })
  const more = `${unnamed.length} more ${lose === unnamed.length ? (lose === 1 ? 'loses' : 'lose') : lose ? 'change' : unnamed.length === 1 ? 'gains' : 'gain'}`
  const step = side === 'dry' ? 25 : 20
  const ys = chosen.map((d) => d.end[1])
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i]!, ys[i - 1]! + step)
  const over = (ys.at(-1) ?? 0) - ceil
  if (over > 0)
    for (let i = ys.length - 1; i >= 0; i--) ys[i] = Math.min(ys[i]!, ceil - (ys.length - 1 - i) * step)
  for (let i = 0; i < ys.length; i++) ys[i] = Math.max(ys[i]!, floor + i * step)
  const x = shape.w - (side === 'dry' ? 172 : 156)
  return chosen
    .map((d, i) => {
      const y = ys[i]!
      const t = d.t
      if (t.uid === 'more')
        return `<text class="${lose === unnamed.length ? 'loses' : lose ? 'on-dry' : 'gains'}" x="${x}" y="${f1(y + 5)}">${more}</text>`
      const moved = side === 'dry' && t.slot?.moved
      const held = side === 'dry' && t.uid === 'withheld' ? ' held' : ''
      const cls =
        side === 'main' ? 'on-main' : !moved ? `on-dry${held}` : t.after < t.before ? 'loses' : 'gains'
      const text =
        side === 'dry' && t.uid !== 'withheld' && (moved || t.after !== t.before)
          ? `${name(t)} ${whole(change(t, sharesOnly)).replace('-', '−').replace(' alpha', '')}`
          : held
            ? `${t.after.toFixed(2)} to nobody`
            : name(t)
      return `<path class="leader" d="M${f1(d.end[0])} ${f1(d.end[1])} C${f1(d.end[0] + 26)} ${f1(d.end[1])} ${f1(x - 30)} ${f1(y)} ${x - 6} ${f1(y)}"/>${equals ? equalSign(x - 13, y, turn(drawn.indexOf(d), drawn.length)) : ''}<text class="${cls}" x="${x}" y="${f1(y + (held ? 8 : 5))}" data-uid="${t.uid}">${escapeText(text)}</text>`
    })
    .join('')
}

/** when a slot turns into mainnet's water, from 0 to 1: the smallest pay first, the largest last */
const turn = (i: number, of: number) => 1 - i / Math.max(1, of - 1)

/** the sign a slot gets at the mouth when its values are the ones mainnet stored; `at`: when, from 0 to 1 */
const equalSign = (x: number, y: number, at: number) =>
  `<g class="equal" style="--at:${at.toFixed(3)}"><circle cx="${f1(x)}" cy="${f1(y)}" r="9"/><path d="M${f1(x - 4)} ${f1(y - 2.4)}h8M${f1(x - 4)} ${f1(y + 2.4)}h8"/></g>`

export interface RiverOptions {
  shape?: Shape
  /** draw mainnet's threads dashed: the unchanged fork has not been compared yet */
  unproven?: boolean
  /** add the unchanged fork, lying on mainnet's own course, for the page to take away thread by thread as it checks */
  checking?: boolean
}

export function river(
  r: Report,
  { shape = WIDE, unproven = false, checking = false }: RiverOptions = {},
): string {
  const list = threads(r)
  const total = list.reduce((n, t) => n + t.before, 0) || list.reduce((n, t) => n + t.after, 0) || 1
  const k = shape.water / total
  const widthsOf = (side: 'before' | 'after') => list.map((t) => Math.min(shape.water * 1.4, t[side] * k))
  const main = course(shape.main, list, widthsOf('before'), shape, true)
  // each thread of the trunk runs on a little way under its own continuation, so that no seam shows at the mark
  const trunk = course(shape.trunk, list, widthsOf('before'), shape, false).map((d, i) => ({
    ...d,
    d: `${d.d}L${main[i]!.d.slice(1).split('L').slice(0, 3).join('L')}`,
  }))
  // the mark stands on the bank, where the fork comes out from under the river
  const [sx, sy] = shape.trunk.at(-1)!
  const river = [...sample(shape.trunk, 40), ...sample(shape.main, 60)].map((q) => q.p)
  const { p: mark, t: spring } = sample(shape.dry, 72).find(({ p }) =>
    river.every((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) >= shape.water / 2),
  )!
  const dry = course(shape.dry, list, widthsOf('after'), shape, true, spring)
  // the same slot on mainnet's course with the fork's width: what the blink shows
  const onto = course(shape.main, list, widthsOf('after'), shape, true)
  const missed = r.control.misses.length > 0
  const sharesOnly = potNotFull(r)

  const bed = (drawn: Drawn[], side: 'before' | 'after') =>
    drawn
      .filter((d) => d.t[side] > DUST)
      .map((d) => `<path class="bed" d="${d.d}" stroke-width="${f1(d.width + 7)}"/>`)
      .join('')
  const water = (drawn: Drawn[], side: 'before' | 'after', dashed: boolean, blink?: Drawn[]) =>
    drawn
      .map((d, i) => {
        if (d.t[side] <= DUST) return ''
        const attrs = `data-uid="${d.t.uid}"${blink ? ` data-on-main="${blink[i]!.d}" data-own="${d.d}"` : ''}`
        const thick = dashed && d.width > 5
        const at = checking ? `;--at:${turn(i, drawn.length).toFixed(3)}` : ''
        const tint = thick
          ? `<path class="tint"${at && ` style="${at.slice(1)}"`} d="${d.d}" stroke-width="${f1(d.width)}" ${attrs}/>`
          : ''
        const pct = change(d.t, sharesOnly)
        return `${tint}<path class="thread${dashed ? ' dashed' : ''}" d="${d.d}" stroke-width="${f1(thick ? d.width * 0.62 : d.width)}"${dashed ? ` stroke-dasharray="${DASH}" stroke-dashoffset="${(i * 31) % 86}"` : ''} style="--i:${i}${at}" ${attrs}>${tip(d.t, pct)}</path>`
      })
      .join('')

  const names = shape.names
    ? `<text class="water-name on-main" x="${shape.names.main[0]}" y="${shape.names.main[1]}" font-size="${shape.names.size}">Mainnet</text>${
        checking
          ? `<text class="water-name on-fork same-name" x="${shape.names.same[0]}" y="${shape.names.same[1]}" font-size="${shape.names.size}">the fork, unchanged</text><text class="water-name equal-name" x="${shape.names.same[0]}" y="${shape.names.same[1]}" font-size="${shape.names.size}"><tspan class="on-fork">the fork</tspan><tspan class="is"> = </tspan><tspan class="on-main">Mainnet</tspan></text>`
          : `<text class="water-name on-fork" x="${shape.names.dry[0]}" y="${shape.names.dry[1]}" font-size="${shape.names.size}">the dry fork</text>`
      }`
    : ''
  const miss = missed
    ? `<g class="miss"><circle cx="${f1(sx + 130)}" cy="${f1(sy + 20)}" r="11"/><text x="${f1(sx + 148)}" y="${f1(sy + 26)}">does not equal mainnet</text></g>`
    : ''
  const paid = list.filter((t) => typeof t.uid === 'number').length
  const summary = `Two rivers. ${paid} of mainnet’s paid slots are drawn one by one, the smallest together; the dry fork shows the same slots after ${r.change.text}. The same numbers are in the Gain and Lose lists.`

  return `<svg class="river${unproven ? ' unproven' : ''}" viewBox="0 0 ${shape.w} ${shape.h}" role="img" aria-label="${escapeText(summary)}" xmlns="http://www.w3.org/2000/svg">
${contours(shape, r.netuid % 7)}
${checking ? '' : `<g class="course dry">${bed(dry, 'after')}${water(dry, 'after', true, onto)}</g>`}
<g class="course main bank">${bed(main, 'before')}</g>
<g class="trunk">${bed(trunk, 'before')}${water(trunk, 'before', false)}</g>
<g class="course main">${water(main, 'before', unproven || missed)}</g>
${checking ? `<g class="course same">${water(main, 'before', true)}</g>` : ''}
<g class="mark"><circle cx="${f1(mark[0])}" cy="${f1(mark[1])}" r="10"/><text x="${f1(mark[0] - 18)}" y="${f1(mark[1] + 16)}" text-anchor="end">block ${r.epochBlock.toLocaleString('en-US')}</text></g>
${names}${miss}
${shape.labels ? `<g class="labels">${labels(main, shape, 'main', 20, shape.h / 2 - 8, sharesOnly, checking)}</g>${checking ? '' : `<g class="labels on-the-fork">${labels(dry, shape, 'dry', shape.h / 2 + 26, shape.h - 10, sharesOnly, false, r.slots)}</g>`}` : ''}
</svg>`
}
