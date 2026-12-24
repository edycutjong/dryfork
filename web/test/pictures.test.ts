import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Report } from '../../core/src/view/index.ts'
import { moves, type ProofRow, proof, still, subnets128, terminal, upgrade } from '../pictures.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const rows = [
  ...new Map(
    read('../../evidence/proof.jsonl')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as ProofRow)
      .map((r) => [String(r.row), r]),
  ).values(),
].filter((r) => r.set !== 'C')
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
    expect(still('<path d="M10.0 20.0L10.5 19.8L-3.0 20.0"/>')).toBe('<path d="M10 20l.5-.2l-13.5 .2"/>')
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
    // the extra one is the stretch in which the three that turn red still lie in the river
    expect(count(subnets128(), /<path/g)).toBe(128 + 1)
    expect(count(subnets128(), /<path class="(left|cut)"/g)).toBe(18)
    expect(count(subnets128(), /<path class="cut"/g)).toBe(3)
  })

  it('draws the three moves without ids or numbers a script would need', () => {
    const file = JSON.parse(read('../public/data/44/reports.json'))
    const report = file.runs.find((r: { report?: Report }) => r.report).report
    expect(moves(report)).not.toMatch(/data-|<title>/)
  })
})
