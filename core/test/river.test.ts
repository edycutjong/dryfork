import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Report } from '../src/report-types.ts'
import { reportDocument } from '../src/view/document.ts'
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

  it('names on a phone the slots that moved most, and what goes to nobody', () => {
    const names = group(river(report, { shape: NARROW }), 'labels on-the-fork')
    expect(count(names, /data-uid="\d+"/g)).toBeGreaterThan(1)
    expect(names).toMatch(/\d+ more (lose|loses|gain|gains|change)/)
    expect(river(report, { shape: NARROW })).not.toContain('<g class="labels">')
  })

  it('leaves the river of a finished report as it was', () => {
    const done = river(report)
    expect(done).toContain('course dry')
    expect(done).not.toMatch(/course same|class="equal"|--at/)
  })
})

describe('a report from a file', () => {
  it('puts no markup of its own into the page, whatever stands where a number belongs', () => {
    const bad = '<img src=x onerror=alert(1)>' as unknown as number
    const slots = report.slots.map((s) => ({
      ...s,
      uid: bad,
      mech: s.mech.map((m) => ({ ...m, id: bad })),
      values: { ...s.values, incentive: { before: bad, after: bad } },
    }))
    const runtime = { ...report.runtime, spec: bad }
    for (const totals of [
      report.totals,
      { ...report.totals, withheld: { ...report.totals.withheld, before: 0, after: 0 } },
    ])
      expect(
        reportDocument({ ...report, netuid: bad, epochBlock: bad, runtime, slots, totals }),
      ).not.toContain('<img')
  })
})

describe('what a stranger reads first', () => {
  const plain = (html: string) => html.replace(/<[^>]+>/g, '')

  it('pay that goes to nobody comes before who gains and who loses, as a share', () => {
    const text = plain(outcome(report))
    expect(text).toMatch(
      /^Half the miners’ pay goes to nobody\. 3 miners and 7 validators lose, 1 validator gains 138%\./,
    )
    expect(text).toMatch(
      /28\.80 of 57\.60 alpha goes to the first competition, where the only miner with a score is the owner’s own slot 6: the chain burns or recycles it\./,
    )
    expect(text).toMatch(/Validator 184 gains because it alone earns dividends there\.$/)
  })

  it('gives a validator’s gain a reason only when no other earns dividends in that mechanism', () => {
    // halved from 12,275 it had no part in the new one; at 9,000 it would have
    const slots = report.slots.map((s) =>
      s.uid === 65 ? { ...s, values: { ...s.values, dividends: { before: 12_275, after: 9_000 } } } : s,
    )
    expect(plain(outcome({ ...report, slots }))).not.toContain('alone earns')
  })

  it('blames the owner’s own slot only when the slot is the owner’s', () => {
    const slots = report.slots.map((s) => (s.uid === 6 ? { ...s, role: ['miner' as const] } : s))
    expect(plain(outcome({ ...report, slots }))).toMatch(/28\.80 of 57\.60 alpha\. Validator 184/)
  })

  it('gives the scores as the reason only when they are: with another miner scored there, it names the slot alone', () => {
    const slots = report.slots.map((s) => {
      const [first, second] = s.mech
      const incentive = { before: 100, after: 100 }
      return s.uid === 245
        ? { ...s, mech: [{ ...first!, values: { ...first!.values, incentive } }, second!] }
        : s
    })
    expect(plain(outcome({ ...report, slots }))).toMatch(
      /28\.80 of 57\.60 alpha falls to the owner’s own slot 6, and the chain burns or recycles it\./,
    )
  })

  it('names the largest loss in alpha when nothing goes to nobody: others lose a larger share of less', () => {
    const totals = { ...report.totals, withheld: { ...report.totals.withheld, before: 0, after: 0 } }
    const text = plain(outcome({ ...report, totals }))
    expect(text).toMatch(/^3 miners and 7 validators lose pay, 1 validator gains 138%\./)
    expect(text).toContain('Most alpha lost: slot 155, 46.08 → 23.04 (−50.0%).')
  })

  it('says "more of" when mainnet already held some back, and no "Half"', () => {
    const { withheld, miners } = report.totals
    const some = { ...withheld, before: 5, after: 5 + (miners.before + 5) / 2 }
    const text = plain(outcome({ ...report, totals: { ...report.totals, withheld: some } }))
    expect(text).toMatch(/^50% more of the miners’ pay goes to nobody\./)
  })

  it('an amount at the mouth stands without its unit, which would be cut off at the edge', () => {
    const file = new URL('../../web/public/data/114/reports.json', import.meta.url)
    const split: Report = JSON.parse(readFileSync(file, 'utf8')).runs[0].report
    const labels = river(split).split('on-the-fork">')[1]!
    expect(labels).toMatch(/>validator 0 \+\d+\.\d+</)
    for (const [, text] of labels.matchAll(/data-uid="[^"]+">([^<]+)</g))
      expect(text!.length).toBeLessThan(23)
  })

  it('the names at the fork’s mouth and the slots without a name add up to the headline', () => {
    const labels = river(report).split('on-the-fork">')[1]!
    const [lose, gain] = [count(labels, /class="loses"[^>]*data-uid/g), count(labels, /class="gains"/g)]
    const more = Number(/>(\d+) more lose</.exec(labels)?.[1])
    expect([lose + more, gain]).toEqual([10, 1])
    expect(labels).toContain('>miner 155 −50%<')
    expect(labels).toContain('>validator 184 +138%<')
    expect(labels).toContain('>28.80 to nobody<')
  })
})
