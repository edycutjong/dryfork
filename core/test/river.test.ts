import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Report } from '../src/report-types.ts'
import { outcome } from '../src/view/report.ts'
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

  it('has an equal sign for every slot named at the mouth, the largest pay last', () => {
    const at = [...svg.matchAll(/<g class="equal" style="--at:([\d.]+)"/g)].map((m) => Number(m[1]))
    expect(at).toHaveLength(9)
    expect(at).toEqual([...at].sort((a, b) => b - a))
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

describe('what a stranger reads first', () => {
  const plain = (html: string) => html.replace(/<[^>]+>/g, '')

  it('pay that goes to nobody comes before who gains and who loses, as a share', () => {
    const text = plain(outcome(report))
    expect(text).toMatch(/^Half the miners’ pay goes to nobody\. 10 slots lose, 1 gains 138%\./)
    // the largest loss is named in alpha: other slots lose a larger share of less
    expect(text).toContain('28.80 of 57.60 alpha. Most alpha lost: slot 155, 46.08 → 23.04 (−50.0%).')
  })

  it('says "more of" when mainnet already held some back, and no "Half"', () => {
    const { withheld, miners } = report.totals
    const some = { ...withheld, before: 5, after: 5 + (miners.before + 5) / 2 }
    const text = plain(outcome({ ...report, totals: { ...report.totals, withheld: some } }))
    expect(text).toMatch(/^50% more of the miners’ pay goes to nobody\./)
  })

  it('the names at the fork’s mouth and the slots without a name add up to the headline', () => {
    const labels = river(report).split('on-the-fork">')[1]!
    const [lose, gain] = [count(labels, /class="loses"[^>]*data-uid/g), count(labels, /class="gains"/g)]
    const more = Number(/>(\d+) more lose</.exec(labels)?.[1])
    expect([lose + more, gain]).toEqual([10, 1])
    expect(labels).toContain('>miner 155 −50.0%<')
    expect(labels).toContain('>validator 184 +137.9%<')
  })
})
