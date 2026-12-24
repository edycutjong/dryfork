import { describe, expect, it } from 'vitest'
import { parseChange } from '../src/change.ts'
import type { Report } from '../src/report-types.ts'
import { command } from '../src/view/report.ts'

const report = (kind: string, text: string) =>
  ({ kind: 'what-if', netuid: 44, epochBlock: 100, change: { kind, text } }) as unknown as Report

describe('the line that repeats a report', () => {
  it('keeps a change that fits on the command line as it was typed', () => {
    expect(command(report('stake', '--stake 12=+100'))).toBe(
      'npx github:edycutjong/dryfork what-if --netuid 44 --block 100 --stake 12=+100',
    )
  })

  it('names a weights file and never copies what the file said into a shell line', () => {
    const json = '{"validator":1,"weights":{"5":1},"note":"$(touch x); \'"}'
    const change = parseChange(`--weights ${json}`)
    const line = command(report(change.kind, change.text))
    expect(line).toBe('npx github:edycutjong/dryfork what-if --netuid 44 --block 100 --weights weights.json')
  })
})
