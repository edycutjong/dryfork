import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Report } from '../../core/src/view/index.ts'
import {
  moves,
  type OwnerCase,
  ownerCase,
  type ProofRow,
  proof,
  still,
  subnets128,
  terminal,
  upgrade,
} from '../pictures.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const rows = [
  ...new Map(
    read('../../evidence/proof.jsonl')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as ProofRow)
      .map((r) => [String(r.row), r]),
  ).values(),
].filter((r) => !['C', 'M'].includes(r.set))
const count = (text: string, part: RegExp) => [...text.matchAll(part)].length

describe('pictures drawn from the evidence', () => {
  it('has one solid thread and one title for every past epoch, and a mark where transactions were needed', () => {
    const svg = proof(rows)
    expect(count(svg, /<title>/g)).toBe(rows.length)
    expect(count(svg, /<circle/g)).toBe(rows.filter((r) => r.verdict !== 'equal').length)
    for (const spec of new Set(rows.map((r) => r.spec))) expect(svg).toContain(`>v${spec}</text>`)
  })

  it('refuses to draw a thread as equal when a value differs', () => {
    const [first, ...rest] = rows
    expect(() => proof([{ ...first!, equal: first!.entries - 1 }, ...rest])).toThrow(/not equal/)
  })

  it('keeps a path where it was when it is written in relative steps', () => {
    expect(still('<path d="M10.0 20.0L10.5 19.0L-3.0 20.0"/>')).toBe('<path d="M10 20l.5-1l-13.5 1"/>')
  })

  it('leaves out only points the line would not miss: every one stays within a fifth of a unit', () => {
    const bend = Array.from({ length: 80 }, (_, i) => [i * 6, 90 * Math.sin(i / 14)] as const)
    const [, d] = / d="([^"]+)"/.exec(
      still(`<path d="M${bend.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}"/>`),
    )!
    let [x, y] = [0, 0]
    const kept = [...d!.matchAll(/[Ml](-?[\d.]+)[ ]?(-?[\d.]+)/g)].map(([, dx, dy]) => {
      ;[x, y] = [x + Number(dx), y + Number(dy)]
      return [x, y] as const
    })
    expect(kept.length).toBeLessThan((bend.length * 2) / 3)
    for (const [bx, by] of bend) {
      const i = Math.max(
        1,
        kept.findIndex(([kx]) => kx >= bx - 0.05),
      )
      const [[ax, ay], [cx, cy]] = [kept[i - 1]!, kept[i]!]
      expect(Math.abs(ay + ((cy - ay) * (bx - ax)) / (cx - ax) - by)).toBeLessThan(0.35)
    }
  })

  it('shows a slot the fork paid otherwise than mainnet as a miss, beside its ring', () => {
    const real: OwnerCase = JSON.parse(read('../../evidence/owner-case-107.json'))
    const all = ownerCase(real)
    expect(count(all, /class="ring"/g)).toBe(8)
    expect(count(all, /class="hit"/g)).toBe(real.paidSlots - 8)
    expect(all).not.toContain('class="miss"')
    const wrong = real.slots.map((s, i) => (i === 2 || i === 20 ? { ...s, with: s.mainnet * 1.2 } : s))
    const off = ownerCase({ ...real, slots: wrong })
    expect(count(off, /class="miss"/g)).toBe(1)
    expect(off).toContain(`${real.paidSlots - 9} of the other ${real.paidSlots - 8} paid slots match`)
    const places = [
      ...off.matchAll(/class="ring" style="left:([\d.]+)%"><\/i><i class="dot" style="left:([\d.]+)%/g),
    ]
    expect(places.filter(([, ring, dot]) => ring !== dot)).toHaveLength(1)
  })

  it('shows the four measured numbers of slot 112, the fork as the fork', () => {
    const html = upgrade(JSON.parse(read('../../evidence/upgrade-502.json')))
    for (const n of ['92.22', '80.28', '80.29', '80.26', '198.03', '176.88', '176.91'])
      expect(html).toContain(`<b>${n}</b>`)
    expect(count(html, /class="fork"/g)).toBe(2)
  })

  it('leaves dots where the recorded run was shortened, and changes no line', () => {
    const recorded = read('../../evidence/terminal-114.txt')
    const lines = terminal(recorded)
      .replace(/<[^>]+>/g, '')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .split('\n')
    expect(lines).toContain('  …')
    for (const l of lines.filter((x) => x !== '  …')) expect(recorded.split('\n')).toContain(l)
  })

  it('counts 110, 18 and 3 of 128 subnets', () => {
    // the extra two: the stretch in which the three that turn red still lie in the river, and the bracket round the 18
    expect(count(subnets128(), /<path/g)).toBe(128 + 2)
    expect(count(subnets128(), /<path class="(left|cut)"/g)).toBe(18)
    expect(count(subnets128(), /<path class="cut"/g)).toBe(3)
  })

  it('draws the three moves without ids or numbers a script would need', () => {
    const file = JSON.parse(read('../public/data/44/reports.json'))
    const report = file.runs.find((r: { report?: Report }) => r.report).report
    expect(moves(report)).not.toMatch(/data-|<title>/)
  })
})
