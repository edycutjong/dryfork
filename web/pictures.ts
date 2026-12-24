import { type Report, river, type Shape } from '../core/src/view/index.ts'

/** Pictures drawn once, when the page is built, from the numbers in evidence/ and web/public/data. */

type Pt = readonly [number, number]
const f = (n: number) => n.toFixed(1)
const n = (x: number) => x.toLocaleString('en-US')

/** a picture that is only looked at: relative steps of a tenth, and nothing a script would need */
export const still = (svg: string) =>
  svg.replace(/ data-(on-main|own|uid)="[^"]*"/g, '').replace(/ d="(M[^"C]+)"/g, (_, d: string) => {
    let [x, y] = [0, 0]
    const tenth = (v: number) => String(Math.round(v) / 10).replace(/^(-?)0\./, '$1.')
    const steps = [...d.matchAll(/([ML])(-?[\d.]+)[ ,](-?[\d.]+)/g)].map(([, kind, a, b]) => {
      const [px, py] = [x, y]
      ;[x, y] = [Math.round(Number(a) * 10), Math.round(Number(b) * 10)]
      return `${kind === 'M' ? 'm' : 'l'}${tenth(x - px)} ${tenth(y - py)}`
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

const STEPS = 60

/** as wide as the values compared; dashed while only the fork had run it, solid from where every value was equal */
export function proof(rows: ProofRow[]): string {
  const off = rows.find((r) => r.equal !== r.entries)
  if (off) throw new Error(`row ${off.row} is not equal to mainnet: this picture has no way to show that yet`)
  const [w, h] = [1440, 560]
  const specs = [...new Set(rows.map((r) => r.spec))].sort((a, b) => a - b)
  const list = [...rows].sort((a, b) => a.spec - b.spec || b.entries - a.entries)
  const k = 150 / list.reduce((sum, r) => sum + r.entries, 0)
  const pitch = (h - 40 - 34 * (specs.length - 1)) / list.length
  const centre: Pt[] = [
    [650, -60],
    [646, 40],
    [690, 150],
    [800, 236],
    [930, 268],
    [1060, h / 2],
    [1290, h / 2],
  ]
  let along = -75
  const threads = list.map((r, i) => {
    const wide = Math.max(0.7, r.entries * k)
    const lane = along + (r.entries * k) / 2
    along += r.entries * k
    const y = 20 + pitch * (i + 0.5) + 34 * specs.indexOf(r.spec)
    const group = list.filter((x) => x.spec === r.spec)
    const place = group.indexOf(r) / (group.length - 1)
    // in the trunk side by side, then each to its own line at the mouth
    const points = Array.from({ length: STEPS + 1 }, (_, j): Pt => {
      const t = j / STEPS
      const [x, mid] = curve(centre, t)
      const [a, b] = [curve(centre, Math.max(0, t - 0.02)), curve(centre, Math.min(1, t + 0.02))]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
      const u = Math.max(0, Math.min(1, (x - 770) / 370))
      const own = u * u * (3 - 2 * u)
      const across = [x - ((b[1] - a[1]) / l) * lane, mid + ((b[0] - a[0]) / l) * lane] as const
      return [across[0] * (1 - own) + x * own, across[1] * (1 - own) + y * own]
    })
    // where the dash ends: staggered, so that the change of water reads as a shore and not as a cut
    const until = Math.round(STEPS * (0.45 + 0.25 * place))
    // straight at the mouth: its two ends are enough
    const d = (part: Pt[]) =>
      `M${part
        .filter((p, j) => p[0] < 1150 || j === part.length - 1)
        .map((p) => `${f(p[0])} ${f(p[1])}`)
        .join('L')}`
    const own = r.verdict !== 'equal'
    return {
      y,
      dry: `<path d="${d(points.slice(0, until + 1))}" stroke-width="${wide.toFixed(2)}" stroke-dashoffset="${(i * 17.3 + ((i * i) % 7) * 9) % 46}"/>`,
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
    `<svg class="proof-river" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMaxYMid meet" role="img" aria-label="${rows.length} threads, one for each past epoch that was run again, in ${specs.length} branches, one for each runtime version. ${n(values)} values were compared and every thread ends in solid blue: equal to mainnet."><g class="ran">${threads.map((t) => t.dry).join('')}</g><g class="is-equal">${threads.map((t) => t.wet).join('')}</g><g class="versions">${labels}</g></svg>`,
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
export function terminal(output: string): string {
  let cut = false
  const out: string[] = []
  for (const line of output.split('\n')) {
    const found = SHOWN.find(([r]) => r.test(line))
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
    [640, -50],
    [628, 30],
    [664, 110],
    [760, 158],
  ],
  main: [
    [760, 158],
    [860, 190],
    [980, 160],
    [1090, 112],
    [1180, 88],
    [1262, 80],
  ],
  dry: [
    [760, 158],
    [776, 236],
    [860, 296],
    [980, 312],
    [1100, 300],
    [1180, 290],
    [1256, 284],
  ],
  spread: 128,
  labels: 6,
  forkLabels: 5,
  grid: 14,
  names: { main: [880, 104], dry: [600, 330], same: [0, 0], size: 38 },
}
export const reach = (r: Report) =>
  still(river(r, { shape: REACH }).replace('<svg ', '<svg preserveAspectRatio="xMaxYMid meet" '))

// ---- for the deck

/** 128 subnets, one stroke each: the ones that had left the default split, and the three that cut miners to 33% */
export const subnets128 = (): string =>
  `<svg class="subnets-128" viewBox="0 0 1720 300" role="img" aria-label="128 strokes, one for each subnet: 110 on the default split, 18 that left it, three of which pushed miners down to 33%.">${Array.from(
    { length: 128 },
    (_, i) => {
      const left = i >= 110
      const cut = i >= 125
      return `<path${cut ? ' class="cut"' : left ? ' class="left"' : ''} d="M${(i * 13.4 + 6).toFixed(1)} ${left ? 60 : 0}V${cut ? 300 : left ? 270 : 200}"/>`
    },
  ).join(
    '',
  )}<text x="4" y="244">110 kept the default split</text><text x="1480" y="40">18 left it</text></svg>`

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
    [960, 200],
    [1110, 150],
    [1232, 134],
  ],
  dry: [
    [500, 236],
    [520, 350],
    [620, 456],
    [780, 512],
    [940, 524],
    [1090, 518],
    [1218, 502],
  ],
  spread: 224,
  labels: 8,
  forkLabels: 7,
  names: { main: [676, 158], dry: [640, 706], same: [0, 0], size: 58 },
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
    [1140, 196],
    [1232, 160],
  ],
  dry: [
    [820, 254],
    [812, 360],
    [880, 460],
    [990, 514],
    [1110, 526],
    [1218, 512],
  ],
  spread: 190,
  labels: 7,
  forkLabels: 6,
  names: { main: [872, 128], dry: [640, 640], same: [0, 0], size: 56 },
}
export const show = (r: Report) => still(river(r, { shape: SHOW }))
export const lastSlide = (r: Report) => still(river(r, { shape: LAST_SLIDE }))
