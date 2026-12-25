import { type Report, river, type Shape } from '../core/src/view/index.ts'

/** Pictures drawn once, when the page is built, from the numbers in evidence/ and web/public/data. */

type Pt = readonly [number, number]
const f = (n: number) => n.toFixed(1)
const n = (x: number) => x.toLocaleString('en-US')

/** the points of a line that matter: without the others it moves by less than `off` (Ramer, Douglas and Peucker) */
function fewer(p: readonly Pt[], off: number): Pt[] {
  const keep = new Set([0, p.length - 1])
  const parts: [number, number][] = [[0, p.length - 1]]
  for (let part = parts.pop(); part; part = parts.pop()) {
    const [i, j] = part
    const [[ax, ay], [bx, by]] = [p[i]!, p[j]!]
    const long = Math.hypot(bx - ax, by - ay)
    let [far, most] = [i, off]
    for (let k = i + 1; k < j; k++) {
      const [x, y] = p[k]!
      const away = long
        ? Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / long
        : Math.hypot(x - ax, y - ay)
      if (away > most) [far, most] = [k, away]
    }
    if (far === i) continue
    keep.add(far)
    parts.push([i, far], [far, j])
  }
  return [...keep].sort((x, y) => x - y).map((k) => p[k]!)
}

/**
 * A contour line: its corners, each rounded off from the middle of one side to the middle of the next. With the corners
 * on whole units the middles are exact, so the short form of the curve (T) can name the middles alone.
 */
function contour(line: string): string {
  const [first, ...curves] = line.slice(1).split('Q')
  const pair = (at: string) => at.trim().split(/[ ,]+/).map(Number)
  const ends = curves.map(pair)
  if (ends.some((c) => c.length !== 4)) return line
  const corners = [pair(first!), ...ends.map((c) => c.slice(0, 2)), ends.at(-1)!.slice(2)] as unknown as Pt[]
  const [start, ...rest] = fewer(corners, 1).map(([x, y]): Pt => [Math.round(x), Math.round(y)])
  const last = rest.pop()!
  if (!rest.length) return `M${start!.join(' ')}L${last.join(' ')}`
  const middle = (i: number) => {
    const [[ax, ay], [bx, by]] = [rest[i]!, rest[i + 1]!]
    return `${(ax + bx) / 2} ${(ay + by) / 2}`
  }
  const middles = rest.slice(1).map((_, i) => middle(i))
  const at = (i: number) => middles[i] ?? last.join(' ')
  return `M${start!.join(' ')}Q${rest[0]!.join(' ')} ${at(0)}${rest
    .slice(1)
    .map((_, i) => `T${at(i + 1)}`)
    .join('')}`
}

/** a picture that is only looked at: the points that matter, as relative steps of a tenth, and nothing a script needs */
export const still = (svg: string, off = 0.2) =>
  svg.replace(/ data-(on-main|own|uid)="[^"]*"/g, '').replace(/ d="(M[^"C]+)"/g, (_, d: string) => {
    let [x, y] = [0, 0]
    const tenth = (v: number) => String(Math.round(v) / 10).replace(/^(-?)0\./, '$1.')
    const lines = d
      .split(/(?=M)/)
      .map((line) => {
        if (line.includes('Q')) return contour(line)
        if (line.includes('Z')) return line
        const points = line.slice(1).split('L')
        const all = points.map((at) => at.trim().split(/[ ,]+/).map(Number) as unknown as Pt)
        return `M${fewer(all, off)
          .map((at) => at.join(' '))
          .join('L')}`
      })
      .join('')
    const steps = [...lines.matchAll(/([MLQT])([^MLQT]+)/g)].map(([, kind, list]) => {
      const [px, py] = [x, y]
      const all = list!
        .trim()
        .split(/[ ,]+/)
        .map((v) => Math.round(Number(v) * 10))
      ;[x, y] = all.slice(-2) as [number, number]
      return kind!.toLowerCase() + all.map((v, i) => tenth(v - (i % 2 ? py : px))).join(' ')
    })
    return ` d="${steps.join('').replace(/ -/g, '-').replace('m', 'M')}"`
  })

// ---- three moves: one river across three sheets

const MOVES: Shape = {
  w: 1440,
  h: 440,
  water: 84,
  trunk: [
    [-60, 150],
    [120, 120],
    [300, 196],
    [470, 240],
    [640, 190],
    [800, 128],
    [930, 150],
    [1010, 196],
  ],
  main: [
    [1010, 196],
    [1100, 226],
    [1210, 186],
    [1330, 118],
    [1480, 84],
  ],
  dry: [
    [1010, 196],
    [1030, 262],
    [1110, 318],
    [1240, 330],
    [1360, 316],
    [1480, 306],
  ],
  spread: 150,
  labels: 0,
  grid: 14,
  names: null,
}

/**
 * The same course on every sheet. On the second lies the fork with nothing changed, dashed, and each slot turns into
 * mainnet's water where it was found equal; on the third the changed fork leaves.
 */
export function moves(r: Report): string {
  const svg = river(r, { shape: MOVES })
  const inner = svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>'))
  const trunk = /<g class="trunk">([\s\S]*?)<\/g>/.exec(inner)![1]!
  const water = [...trunk.matchAll(/<path class="thread" d="M([^"]+)" stroke-width="([\d.]+)"/g)]
  const same = water
    .map(([, d, width], i) => {
      const until = 640 + 270 * (1 - i / Math.max(1, water.length - 1)) // the smallest pay first, the largest last
      const on = d!.split('L').filter((p) => {
        const x = Number(p.split(' ')[0])
        return x > 500 && x < until
      })
      if (on.length < 2) return ''
      const w = Number(width)
      const path = `d="M${on.join('L')}"`
      return `${w > 5 ? `<path class="tint" ${path} stroke-width="${f(w)}"/>` : ''}<path class="thread" ${path} stroke-width="${f(w > 5 ? w * 0.62 : w)}" stroke-dasharray="26 7 6 7" stroke-dashoffset="${(i * 31) % 46}"/>`
    })
    .join('')
  return still(inner)
    .replace(/<text x="[\d.]+" y="[\d.]+" text-anchor="end">block [\d,]+<\/text>/, '')
    .replace('<g class="mark">', `<g class="dry-over">${still(same)}</g><g class="mark">`)
    .replace(/<title>[\s\S]*?<\/title>/g, '')
}

// ---- the proof: one thread is one past epoch

export interface ProofRow {
  row: string | number
  set: string
  netuid: number
  block: number
  spec: number
  entries: number
  equal: number
  verdict: string
}

const curve = (p: readonly Pt[], t: number): Pt => {
  const last = p.length - 1
  const i = Math.min(last - 1, Math.floor(t * last))
  const u = t * last - i
  const q = (k: number) => p[Math.max(0, Math.min(last, k))]!
  const axis = (a: 0 | 1) => {
    const [w, x, y, z] = [q(i - 1)[a], q(i)[a], q(i + 1)[a], q(i + 2)[a]]
    return (
      0.5 * (2 * x + (y - w) * u + (2 * w - 5 * x + 4 * y - z) * u * u + (3 * x - w - 3 * y + z) * u * u * u)
    )
  }
  return [axis(0), axis(1)]
}

const STEPS = 84
/** one long and three short, as on the other rivers: drawn, blank, drawn, blank … along the middle of the river */
const SIGN = [60, 7, 6, 7, 6, 7, 6, 7]

/** as wide as the values compared; dashed while only the fork had run it, solid from where every value was equal */
export function proof(rows: ProofRow[]): string {
  const off = rows.find((r) => r.equal !== r.entries)
  if (off) throw new Error(`row ${off.row} is not equal to mainnet: this picture has no way to show that yet`)
  const w = 1440
  const specs = [...new Set(rows.map((r) => r.spec))].sort((a, b) => a - b)
  const list = [...rows].sort((a, b) => a.spec - b.spec || b.entries - a.entries)
  const TRUNK = 190
  const k = TRUNK / list.reduce((sum, r) => sum + r.entries, 0)
  const pitch = 4 // whole pixels at the mouth, where the lines run level
  const h = 40 + pitch * list.length + 34 * (specs.length - 1)
  const centre: Pt[] = [
    [676, -60],
    [672, 40],
    [714, 160],
    [816, 252],
    [940, 292],
    [1070, h / 2],
    [1290, h / 2],
  ]
  // how far along its middle the river has come at each step, and back
  const FINE = 500
  const far = [0]
  for (let j = 1; j <= FINE; j++) {
    const [a, b] = [curve(centre, (j - 1) / FINE), curve(centre, j / FINE)]
    far.push(far[j - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1]))
  }
  const when = (s: number) => {
    const j = Math.max(
      1,
      far.findIndex((x) => x >= s),
    )
    return s >= far[FINE]! ? 1 : (j - 1 + (s - far[j - 1]!) / (far[j]! - far[j - 1]!)) / FINE
  }
  let along = -TRUNK / 2
  const threads = list.map((r, i) => {
    const wide = r.entries * k
    const lane = along + (r.entries * k) / 2
    along += r.entries * k
    const y = 20 + pitch * (i + 0.5) + 34 * specs.indexOf(r.spec)
    const group = list.filter((x) => x.spec === r.spec)
    const place = group.indexOf(r) / (group.length - 1)
    // in the trunk side by side, then each to its own line at the mouth
    const at = (t: number): Pt => {
      const [x, mid] = curve(centre, t)
      const [a, b] = [curve(centre, Math.max(0, t - 0.02)), curve(centre, Math.min(1, t + 0.02))]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
      const u = Math.max(0, Math.min(1, (x - 760) / 480))
      const own = u * u * u * (10 - 15 * u + 6 * u * u)
      const across = [x - ((b[1] - a[1]) / l) * lane, mid + ((b[0] - a[0]) / l) * lane] as const
      return [across[0] * (1 - own) + x * own, across[1] * (1 - own) + y * own]
    }
    const points = Array.from({ length: STEPS + 1 }, (_, j) => at(j / STEPS))
    // where the dash ends: staggered, so that the change of water reads as a shore and not as a cut
    const until = Math.round(STEPS * (0.45 + 0.25 * place))
    // straight at the mouth: its two ends are enough
    const d = (part: readonly Pt[]) =>
      `M${part
        .filter((p, j) => p[0] < 1244 || j === part.length - 1)
        .map((p) => `${f(p[0])} ${f(p[1])}`)
        .join('L')}`
    const own = r.verdict !== 'equal'
    const ran = points.slice(0, until + 1)
    // every thread is cut where the river's middle has come equally far, so that a dash is one clean bar across the water;
    // the epochs of one runtime are one stream, and each stream starts its dashes a little later than the one beside it
    const end = until / STEPS
    let dashes = ''
    for (let s = -specs.indexOf(r.spec) * 31, n = 0; ; s += SIGN[n++ % SIGN.length]!) {
      const [from, to] = [when(Math.max(0, s)), Math.min(end, when(Math.max(0, s + SIGN[n % SIGN.length]!)))]
      if (from >= end) break
      if (n % 2 || to <= from) continue
      const part = [at(from), ...points.filter((_, j) => j / STEPS > from && j / STEPS < to), at(to)]
      dashes += `M${part.map((p) => `${f(p[0])} ${f(p[1])}`).join('L')}`
    }
    return {
      y,
      // under the dashes a light tint, so that they read as one water; a third of the points is enough for it
      bed: `<path d="${d(ran.filter((_, j) => j % 3 === 0 || j === until))}" stroke-width="${(wide + 0.6).toFixed(2)}"/>`,
      dry: `<path d="${dashes}" stroke-width="${wide.toFixed(2)}"/>`,
      wet: `<path d="${d(points.slice(until))}" stroke-width="${wide.toFixed(2)}" style="--i:${i}"><title>Subnet ${r.netuid}, block ${n(r.block)}: ${n(r.equal)} of ${n(r.entries)} values equal${own ? ", with the block's own transactions" : ''}</title></path>${own ? `<circle cx="1297" cy="${f(y)}" r="2.6"/>` : ''}`,
    }
  })
  const labels = specs
    .map((s) => {
      const at = threads.filter((_, i) => list[i]!.spec === s)
      const y = (at[0]!.y + at.at(-1)!.y) / 2
      return `<text x="1318" y="${f(y - 1)}">v${s}</text><text class="of" x="1318" y="${f(y + 20)}">${at.length} epochs</text>`
    })
    .join('')
  const values = rows.reduce((sum, r) => sum + r.entries, 0)
  return still(
    `<svg class="proof-river" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMaxYMid meet" role="img" aria-label="${rows.length} threads, one for each past epoch that was run again, in ${specs.length} branches, one for each runtime version. ${n(values)} values were compared and every thread ends in solid blue: equal to mainnet."><g class="ran-bed">${threads.map((t) => t.bed).join('')}</g><g class="ran">${threads.map((t) => t.dry).join('')}</g><g class="is-equal">${threads.map((t) => t.wet).join('')}</g><g class="versions">${labels}</g></svg>`,
    0.4, // its threads are two units wide
  )
}

// ---- a release that moved pay

interface Measured {
  what: string
  epochBlock: number
  pay: number
  payPerMillionDividendPoints: number
}
interface UpgradeEvidence {
  slot112OnSubnet44: Measured[]
  slot77OnSubnet13: Measured[]
  pairs: { netuid: number; movedOnePercentOrMore: { uid: number; pct: number }[] }[]
}

export function upgrade(e: UpgradeEvidence): string {
  const figure = (netuid: number, uid: number, list: Measured[]) => {
    const pct = e.pairs
      .find((p) => p.netuid === netuid)!
      .movedOnePercentOrMore.find((s) => s.uid === uid)!.pct
    // the same epoch under both releases: mainnet's own, then the fork's
    const paid = [list[0], list.find((m) => m.what.startsWith('the fork'))]
    const most = Math.max(...list.map((m) => m.payPerMillionDividendPoints))
    const bars = list
      .map((m) => {
        const fork = m.what.startsWith('the fork')
        const said = fork
          ? 'the fork, same epoch, v502'
          : m.what.includes('v501')
            ? 'mainnet, last epoch of v501'
            : `mainnet, ${m.what.includes('second') ? 'second' : 'first'} epoch of v502`
        return `<li${fork ? ' class="fork"' : ''}><span class="said">${said}</span><i style="--w:${((m.payPerMillionDividendPoints / most) * 100).toFixed(2)}%"></i><b>${m.payPerMillionDividendPoints.toFixed(2)}</b></li>`
      })
      .join('')
    return `<figure><figcaption>Subnet ${netuid}, validator ${uid} <span class="loses">−${Math.abs(pct).toFixed(2)}%</span> <small>${paid[0]!.pay.toFixed(3)} → ${paid[1]!.pay.toFixed(3)} alpha</small></figcaption><ol>${bars}</ol></figure>`
  }
  return `<div class="releases">${figure(44, 112, e.slot112OnSubnet44)}${figure(13, 77, e.slot77OnSubnet13)}</div>`
}

// ---- a recorded run, shortened where the dots are

const SHOWN: [RegExp, string?][] = [
  [/^\$ /, 'typed'],
  [/^ {2}forked mainnet/],
  [/^ {2}loaded /],
  [/^ {2}ran the epoch/],
  [/^ {2}unchanged side/, 'as-stored'],
  [/^ {2}ran it again/],
  [/^Lose/, 'loses'],
  [/slot +(180|182|125) /, 'loses'],
  [/^Gain/, 'gains'],
  [/slot +(0|5|1) /, 'gains'],
  [/^Next/, 'next'],
]
/** `without`: lines a smaller frame has no room for; the dots stand for them too */
export function terminal(output: string, without?: RegExp): string {
  let cut = false
  const out: string[] = []
  for (const line of output.split('\n')) {
    const found = without?.test(line) ? undefined : SHOWN.find(([r]) => r.test(line))
    if (!found) {
      if (line.trim() && !line.startsWith('#')) cut = true
      continue
    }
    if (cut) out.push('<span class="cut">  …</span>')
    cut = false
    const safe = line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    out.push(`<span${found[1] ? ` class="${found[1]}"` : ''}>${safe}</span>`)
  }
  return out.join('\n')
}

// ---- the last reach: another subnet, another change

const REACH: Shape = {
  w: 1440,
  h: 400,
  water: 74,
  trunk: [
    [662, -130],
    [640, -50],
    [628, 30],
    [664, 110],
    [760, 158],
  ],
  main: [
    [760, 158],
    [860, 190],
    [980, 160],
    [1080, 114],
    [1156, 94],
    [1218, 92],
  ],
  dry: [
    [760, 158],
    [776, 236],
    [860, 296],
    [980, 312],
    [1090, 302],
    [1160, 294],
    [1212, 293],
  ],
  spread: 128,
  labels: 6,
  forkLabels: 5,
  grid: 14,
  bleed: 28,
  names: { main: [818, 82], dry: [600, 330], same: [0, 0], size: 38 },
}
export const reach = (r: Report) =>
  still(river(r, { shape: REACH }).replace('<svg ', '<svg preserveAspectRatio="xMaxYMid meet" '))

// ---- for the deck

/** 128 subnets, one thread each: the ones that left the default split leave the river, three of them cut miners to 33% and turn
 * red where they part from it */
export const subnets128 = (): string => {
  const stay: string[] = []
  const paths = Array.from({ length: 128 }, (_, i) => {
    const left = i >= 110
    const cut = i >= 125
    const down = left ? 118 + (i - 110) * 4 + (cut ? 96 : 0) : 0
    const at = Array.from({ length: 87 }, (_, j) => {
      const x = j * 16 - 90
      const u = Math.max(0, Math.min(1, (x - 430 - (127 - i) * (left ? 9 : 0)) / 640))
      const y =
        40 +
        i * 2 +
        Math.floor(i / 10) * 1.6 + // a hair of ground after every tenth: the river can be counted
        26 * Math.sin(x / 210 + 0.6) * (1 - 0.8 * u) +
        down * u * u * u * (10 - 15 * u + 6 * u * u)
      return { to: `${x} ${f(y)}`, gone: u > 0.12 }
    })
    const line = at.map((p) => p.to)
    const parts = at.findIndex((p) => p.gone)
    if (cut) stay.push(`M${line.slice(0, parts + 1).join('L')}`)
    return `<path${cut ? ' class="cut"' : left ? ' class="left"' : ''} d="M${line.slice(cut ? parts : 0).join('L')}"/>`
  }).join('')
  return still(
    `<svg class="subnets-128" viewBox="0 0 1690 590" role="img" aria-label="A river of 128 threads, one for each subnet: 110 stay on the default split, 18 leave it, and three of those took miners from 41% down to 33%."><g class="stay"><path d="${stay.join('')}"/></g>${paths}<text x="1322" y="146">110 kept the</text><text x="1322" y="188">default pay split</text><path class="both" d="M1294 392L1306 392L1306 573L1294 573"/><text class="left" x="1322" y="420">18 left it</text><text class="cut" x="1322" y="524">3 cut the miners’ share</text><text class="cut most" x="1319" y="598">41% → 33%</text></svg>`,
  )
}

const SHOW: Shape = {
  ...REACH,
  h: 780,
  water: 112,
  trunk: [
    [-60, 110],
    [90, 140],
    [230, 92],
    [380, 140],
    [500, 236],
  ],
  main: [
    [500, 236],
    [640, 306],
    [800, 276],
    [960, 202],
    [1090, 152],
    [1168, 138],
    [1222, 136],
  ],
  dry: [
    [500, 236],
    [520, 350],
    [620, 456],
    [780, 512],
    [940, 524],
    [1080, 516],
    [1160, 508],
    [1212, 507],
  ],
  spread: 224,
  labels: 8,
  forkLabels: 7,
  names: { main: [650, 140], dry: [640, 706], same: [0, 0], size: 58 },
}
const LAST_SLIDE: Shape = {
  ...REACH,
  h: 780,
  water: 104,
  trunk: [
    [716, -60],
    [690, 60],
    [720, 180],
    [820, 254],
  ],
  main: [
    [820, 254],
    [930, 296],
    [1044, 262],
    [1124, 200],
    [1176, 169],
    [1224, 157],
  ],
  dry: [
    [820, 254],
    [812, 360],
    [880, 460],
    [990, 514],
    [1100, 524],
    [1160, 518],
    [1212, 517],
  ],
  spread: 190,
  labels: 7,
  forkLabels: 6,
  names: { main: [836, 116], dry: [640, 640], same: [0, 0], size: 56 },
}
export const show = (r: Report) => still(river(r, { shape: SHOW }))
export const lastSlide = (r: Report) => still(river(r, { shape: LAST_SLIDE }))

// ---- one change an owner really made: what the fork paid, slot by slot, against mainnet's own record

export interface OwnerCase {
  row: string
  netuid: number
  subnetName: string
  proof: { block: number; entries: number; equal: number; realChange: { call: number; text: string } }
  slotsMoved: number[]
  sameAsMainnet: number
  paidSlots: number
  slots: { uid: number; without: number; with: number; mainnet: number }[]
}

/** the whole pay, to its last digit: nine places of alpha, the first four as large as the rest of the table */
const digits = (x: number) => {
  const [, head, tail] = /^(\d+\.\d{4})(\d{5})$/.exec(x.toFixed(9))!
  return `${head}<small>${tail}</small>`
}
/**
 * The line is the pay under the old setting. The dot is what the fork paid with the owner's change made again, the ring
 * is what mainnet paid. A dot that missed its ring would stand beside it.
 */
export function ownerCase(c: OwnerCase, most = 8): string {
  const move = (after: number, before: number) => (before ? 100 * (after / before - 1) : 0)
  const all = c.slots.flatMap((s) => [move(s.with, s.without), move(s.mainnet, s.without)])
  const [low, high] = [Math.min(-2, ...all), Math.max(2, ...all)]
  const at = (percent: number) => (6 + (88 * (percent - low)) / (high - low)).toFixed(2)
  const says = (p: number) => (Math.abs(p) < 0.05 ? '0.0%' : `${p < 0 ? '−' : '+'}${Math.abs(p).toFixed(1)}%`)
  const rows = c.slots.slice(0, most).map((s) => {
    const [fork, real] = [move(s.with, s.without), move(s.mainnet, s.without)]
    return `<tr role="row"><th role="rowheader" scope="row">${s.uid}</th><td class="track" aria-hidden="true"><i class="ring" style="left:${at(real)}%"></i><i class="dot" style="left:${at(fork)}%;--from:${at(0)}%"></i></td><td role="cell" class="by">${says(fork)}</td><td role="cell">${digits(s.with)}</td><td role="cell">${digits(s.mainnet)}</td></tr>`
  })
  const more = c.slots.slice(most)
  const hits = more
    .map(
      (s) =>
        `<i class="${s.with === s.mainnet ? 'hit' : 'miss'}" title="slot ${s.uid}: ${s.with} on the fork, ${s.mainnet} on mainnet"></i>`,
    )
    .join('')
  const same = more.filter((s) => s.with === s.mainnet).length
  return `<table role="table" class="case-table" style="--zero:${at(0)}%"><thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Slot</th><th class="track-head" aria-hidden="true"><span>before → more</span></th><th role="columnheader" scope="col">vs before</th><th role="columnheader" scope="col">Fork paid</th><th role="columnheader" scope="col">Mainnet paid</th></tr></thead><tbody role="rowgroup">${rows.join('')}</tbody></table>
<p class="case-more"><span class="hits" aria-hidden="true">${hits}</span> ${same === more.length ? `The other ${same} paid slots match too.` : `${same} of the other ${more.length} paid slots match.`}</p>`
}
