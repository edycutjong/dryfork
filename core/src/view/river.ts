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
interface Step {
  p: Pt
  /** which way is across */
  n: Pt
  t: number
}

/** The points as one line, at even distances, with every corner worn round, as water would: `reach` is how far, in pixels. */
function worn(points: readonly Pt[], reach: number): Pt[] {
  const raw = Array.from({ length: 401 }, (_, i) => at(points, i / 400))
  const far = [0]
  for (let i = 1; i < raw.length; i++)
    far.push(far[i - 1]! + Math.hypot(raw[i]![0] - raw[i - 1]![0], raw[i]![1] - raw[i - 1]![1]))
  const n = Math.max(24, Math.round(far.at(-1)! / 6))
  let k = 0
  let line = Array.from({ length: n + 1 }, (_, i): Pt => {
    const d = (far.at(-1)! * i) / n
    while (k < raw.length - 2 && far[k + 1]! < d) k++
    const u = (d - far[k]!) / (far[k + 1]! - far[k]! || 1)
    return [raw[k]![0] + (raw[k + 1]![0] - raw[k]![0]) * u, raw[k]![1] + (raw[k + 1]![1] - raw[k]![1]) * u]
  })
  for (let pass = 2 * (reach / 6) ** 2; pass > 0; pass--)
    line = line.map((p, i): Pt => {
      if (i === 0 || i === n) return p
      const [a, b] = [line[i - 1]!, line[i + 1]!]
      return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4]
    })
  return line
}

/** `n` even steps along a part of a line; what is across is read from the whole line, so that two parts meet without a kink */
const steps = (line: readonly Pt[], from: number, to: number, n: number): Step[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const on = (x: number): Pt => {
      const c = Math.max(0, Math.min(line.length - 1, x))
      const k = Math.min(line.length - 2, Math.floor(c))
      const [a, b] = [line[k]!, line[k + 1]!]
      return [a[0] + (b[0] - a[0]) * (c - k), a[1] + (b[1] - a[1]) * (c - k)]
    }
    const x = from + ((to - from) * i) / n
    const [a, b] = [on(x - 2), on(x + 2)]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    return { p: on(x), n: [-(b[1] - a[1]) / l, (b[0] - a[0]) / l], t: i / n }
  })

/** trunk and mainnet's course are one river; the fork leaves it at the end of the trunk */
function courses(shape: Shape) {
  const reach = shape.water * 0.36
  const river = worn([...shape.trunk, ...shape.main.slice(1)], reach)
  const [x, y] = shape.trunk.at(-1)!
  const away = river.map((p) => Math.hypot(p[0] - x, p[1] - y))
  const fork = away.indexOf(Math.min(...away))
  return { river, fork, dry: worn([river[fork]!, ...shape.dry.slice(1)], reach) }
}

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
  /** the room for the names on the fork's course: from the right edge, from the top, and from name to name */
  forkRoom?: { right: number; top: number; step: number }
  /** how fine the contour lines are traced, in pixels */
  grid?: number
  /** how far the contour lines run on past the picture's edge, in pixels */
  bleed?: number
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
    [790, 128],
    [892, 124],
  ],
  dry: [
    [300, 178],
    [330, 250],
    [405, 330],
    [500, 362],
    [650, 356],
    [790, 332],
    [888, 328],
  ],
  spread: 162,
  labels: 9,
  forkLabels: 6,
  names: { main: [476, 108], dry: [64, 418], same: [470, 306], size: 36 },
}

export const NARROW: Shape = {
  w: 390,
  h: 232,
  water: 42,
  trunk: [
    [-24, 34],
    [22, 48],
    [62, 44],
    [98, 74],
  ],
  main: [
    [98, 74],
    [146, 104],
    [212, 92],
    [290, 60],
    [360, 44],
    [414, 38],
  ],
  dry: [
    [98, 74],
    [102, 122],
    [136, 160],
    [182, 172],
    [228, 174],
  ],
  spread: 62,
  labels: 0,
  forkLabels: 4,
  forkRoom: { right: 140, top: 128, step: 19 },
  names: { main: [138, 44], dry: [10, 214], same: [112, 176], size: 25 },
}

const f1 = (n: number) => n.toFixed(1)

/** contour lines around the water, by marching squares, joined into curves; deterministic for a given shape and subnet */
function contours(shape: Shape, seed: number): string {
  const { river, dry } = courses(shape)
  const pts = [...river, ...dry].filter((_, i) => i % 3 === 0)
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
  const off = shape.bleed ?? 0
  const nx = Math.ceil((shape.w + 2 * off) / g) + 2
  const ny = Math.ceil((shape.h + 2 * off) / g) + 2
  const field = Array.from({ length: ny }, (_, j) =>
    Array.from({ length: nx }, (_, i) => height(i * g - off, j * g - off)),
  )
  let out = ''
  for (let level = -20, k = 0; level < 520; level += 22, k++) {
    // where the level crosses the grid, and which crossings share a square
    const point = new Map<string, Pt>()
    const next = new Map<string, string[]>()
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const met: string[] = []
        for (const [di, dj, right] of [
          [0, 0, true],
          [1, 0, false],
          [0, 1, true],
          [0, 0, false],
        ] as const) {
          const [x, y] = [i + di, j + dj]
          const a = field[y]![x]!
          const b = right ? field[y]![x + 1]! : field[y + 1]![x]!
          if (a < level === b < level) continue
          const u = (level - a) / (b - a)
          const key = `${x},${y},${right}`
          point.set(key, [(x + (right ? u : 0)) * g - off, (y + (right ? 0 : u)) * g - off])
          met.push(key)
        }
        for (let e = 0; e + 1 < met.length; e += 2)
          for (const [a, b] of [
            [met[e]!, met[e + 1]!],
            [met[e + 1]!, met[e]!],
          ] as const)
            next.set(a, [...(next.get(a) ?? []), b])
      }
    let d = ''
    const seen = new Set<string>()
    // open lines from their ends first, then the closed ones
    for (const start of [...next.keys()].sort((a, b) => next.get(a)!.length - next.get(b)!.length)) {
      if (seen.has(start)) continue
      const line: Pt[] = []
      for (let key: string | undefined = start; key; key = next.get(key)!.find((x) => !seen.has(x))) {
        seen.add(key)
        line.push(point.get(key)!)
      }
      if (line.length < 3) continue
      if (next.get(start)!.length === 2) line.push(line[0]!)
      // through the middles, bent at the crossings
      d += `M${f1(line[0]![0])} ${f1(line[0]![1])}`
      for (let i = 1; i < line.length - 1; i++) {
        const [p, q] = [line[i]!, line[i + 1]!]
        const to = i === line.length - 2 ? q : [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
        d += `Q${f1(p[0])} ${f1(p[1])} ${f1(to[0]!)} ${f1(to[1]!)}`
      }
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
  s: Step[],
  list: Thread[],
  widths: number[],
  shape: Shape,
  fan: boolean,
  spring?: number,
): Drawn[] {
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
  `<title>${escapeText(name(t))}: ${t.before.toFixed(4)} → ${t.after.toFixed(4)} alpha (${pct})</title>`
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
      .slice(
        0,
        Math.max(0, (side === 'dry' ? (shape.forkLabels ?? shape.labels) : shape.labels) - held.length),
      ),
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
  const room = side === 'dry' ? shape.forkRoom : undefined
  const step = room?.step ?? (side === 'dry' ? 25 : 20)
  const ys = chosen.map((d) => d.end[1])
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i]!, ys[i - 1]! + step)
  const over = (ys.at(-1) ?? 0) - ceil
  if (over > 0)
    for (let i = ys.length - 1; i >= 0; i--) ys[i] = Math.min(ys[i]!, ceil - (ys.length - 1 - i) * step)
  for (let i = 0; i < ys.length; i++) ys[i] = Math.max(ys[i]!, floor + i * step)
  const x = shape.w - (room?.right ?? (side === 'dry' ? 172 : 156))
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
      const half = Math.max(0, x - 6 - d.end[0]) / 2
      return `<path class="leader" d="M${f1(d.end[0])} ${f1(d.end[1])} C${f1(d.end[0] + half)} ${f1(d.end[1])} ${f1(x - 6 - half)} ${f1(y)} ${x - 6} ${f1(y)}"/>${equals ? equalSign(x - 13, y, turn(drawn.indexOf(d), drawn.length)) : ''}<text class="${cls}" x="${x}" y="${f1(y + (held ? 8 : 5))}" data-uid="${escapeText(t.uid)}">${escapeText(text)}</text>`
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
  const line = courses(shape)
  const mainland = steps(line.river, line.fork, line.river.length - 1, 72)
  const main = course(mainland, list, widthsOf('before'), shape, true)
  // each thread of the trunk runs on a little way under its own continuation, so that no seam shows at the mark
  const trunk = course(steps(line.river, 0, line.fork, 72), list, widthsOf('before'), shape, false).map(
    (d, i) => ({
      ...d,
      d: `${d.d}L${main[i]!.d.slice(1).split('L').slice(0, 3).join('L')}`,
    }),
  )
  // the mark stands on the bank, where the fork comes out from under the river
  const [sx, sy] = shape.trunk.at(-1)!
  const leaving = steps(line.dry, 0, line.dry.length - 1, 72)
  const { p: mark, t: spring } = leaving.find(({ p }) =>
    line.river.every((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) >= shape.water / 2),
  )!
  const dry = course(leaving, list, widthsOf('after'), shape, true, spring)
  // the same slot on mainnet's course with the fork's width: what the blink shows
  const onto = course(mainland, list, widthsOf('after'), shape, true)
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
        const attrs = `data-uid="${escapeText(d.t.uid)}"${blink ? ` data-on-main="${blink[i]!.d}" data-own="${d.d}"` : ''}`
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
  const summary = `Two rivers. ${paid} paid slots are drawn one by one, the smallest together; the dry fork shows the same slots after ${r.change.text}. The same numbers are in the Gain and Lose lists.`

  return `<svg class="river${unproven ? ' unproven' : ''}" viewBox="0 0 ${shape.w} ${shape.h}" role="img" aria-label="${escapeText(summary)}" xmlns="http://www.w3.org/2000/svg">
${contours(shape, r.netuid % 7)}
${checking ? '' : `<g class="course dry">${bed(dry, 'after')}${water(dry, 'after', true, onto)}</g>`}
<g class="course main bank">${bed(main, 'before')}</g>
<g class="trunk">${bed(trunk, 'before')}${water(trunk, 'before', false)}</g>
<g class="course main">${water(main, 'before', unproven || missed)}</g>
${checking ? `<g class="course same">${water(main, 'before', true)}</g>` : ''}
<g class="mark"><circle cx="${f1(mark[0])}" cy="${f1(mark[1])}" r="10"/><text x="${f1(mark[0] - 18)}" y="${f1(mark[1] + 16)}" text-anchor="end">block ${Number(r.epochBlock).toLocaleString('en-US')}</text></g>
${names}${miss}
${shape.labels ? `<g class="labels">${labels(main, shape, 'main', 20, shape.h / 2 - 8, sharesOnly, checking)}</g>` : ''}${
  checking || !(shape.labels || shape.forkLabels)
    ? ''
    : `<g class="labels on-the-fork">${labels(dry, shape, 'dry', shape.forkRoom?.top ?? shape.h / 2 + 26, shape.h - 10, sharesOnly, false, r.slots)}</g>`
}
</svg>`
}
