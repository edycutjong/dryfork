import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Report } from '../src/report-types.ts'
import { NARROW, river } from '../src/view/river.ts'

const evidence = new URL('../../evidence/report-44-mechanisms.json', import.meta.url)
const report: Report = JSON.parse(readFileSync(evidence, 'utf8'))
const count = (svg: string, what: RegExp) => (svg.match(what) ?? []).length
const group = (svg: string, name: string) => svg.split(`<g class="${name}">`)[1]?.split('</g>')[0] ?? ''
const paid = report.slots.filter((s) => s.before > 0).length

describe('the river while the unchanged fork is compared', () => {
  const svg = river(report, { checking: true })

  it('lays one dashed thread of the fork over every slot mainnet paid', () => {
    expect(paid).toBeGreaterThan(5)
    expect(count(group(svg, 'course same'), /class="thread dashed/g)).toBe(paid)
    expect(count(group(svg, 'course main'), /class="thread"/g)).toBe(paid)
  })

  it('shows nothing of the change: its answer is not known yet', () => {
    expect(svg).not.toContain('course dry')
    expect(svg).not.toContain('on-the-fork')
    expect(svg).not.toMatch(/[+−]\d+(\.\d+)?%<\/text>/)
  })

  it('has an equal sign for every slot named at the mouth, in the order of the threads', () => {
    const at = [...svg.matchAll(/<g class="equal" style="--at:([\d.]+)"/g)].map((m) => Number(m[1]))
    expect(at).toHaveLength(9)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  it('works without labels, as on a phone', () => {
    const phone = river(report, { shape: NARROW, checking: true })
    expect(count(group(phone, 'course same'), /class="thread dashed/g)).toBe(paid)
    expect(phone).not.toContain('class="equal"')
  })

  it('leaves the river of a finished report as it was', () => {
    const done = river(report)
    expect(done).toContain('course dry')
    expect(done).not.toMatch(/course same|class="equal"|--at/)
  })
})
