import { describe, expect, it } from 'vitest'
import { withoutSender } from '../src/apply.ts'
import { parseChange } from '../src/change.ts'
import { NothingToMeasure, Usage } from '../src/errors.ts'
import { boolList, compactOf, u16List, u64List } from '../src/keys.ts'

describe('reading a change', () => {
  it('takes a setting as an owner would type it', () => {
    const c = parseChange('--set epoch_consensus=null')
    expect(c).toMatchObject({ kind: 'setting', value: 'Null', text: '--set epoch_consensus=null' })
    expect(parseChange('--set yuma3_enabled=on')).toMatchObject({ value: true })
    expect(parseChange('--set mechanism_split=32767,32768')).toMatchObject({ value: [32767, 32768] })
    expect(parseChange('--set activity_cutoff_factor=1000')).toMatchObject({ value: 1000 })
  })

  it.each([
    ['--set epoch_consensus=Yuma3', /takes yuma or null/],
    ['--set epoch_consensus', /needs name=value/],
    ['--set toString=1', /unknown setting/],
    ['--set activity_cutoff_factor=-5', /not "-5"/],
    ['--set activity_cutoff_factor=1e3', /not "1e3"/],
    ['--split miner=33', /exactly one part/],
    ['--split miner=rest,validator=rest', /exactly one part/],
    ['--split miner=133,validator=rest', /from 0 to 100/],
    ['--split miner=33,miner=rest', /twice/],
    ['--split gamma=1,miner=rest', /--split takes/],
    ['--silence twelve', /slot number/],
    ['--silence 70000', /slot number/],
    ['--stake 12=100', /12=\+100/],
    ['--stake 12=+0', /above 0/],
    ['--weights {', /JSON/],
    ['--weights {"validator":1,"weights":{"5":0}}', /all 0/],
    ['--weights {"validator":1,"weights":{"5":-1}}', /share/],
    ['--weights []', /one row/],
    ['--burn all', /not a change/],
  ])('refuses %s', (text, message) => {
    expect(() => parseChange(text)).toThrow(Usage)
    expect(() => parseChange(text)).toThrow(message)
  })

  it('says why a known setting cannot be measured', () => {
    expect(() => parseChange('--set tempo=100')).toThrow(NothingToMeasure)
    expect(() => parseChange('--set immunity_period=100')).toThrow(/protects new slots/)
  })

  it('reads stake to the last rao', () => {
    expect(parseChange('--stake 12=+100')).toMatchObject({ uid: 12, rao: 100_000_000_000n })
    expect(parseChange('--stake 12=-0.000000001')).toMatchObject({ uid: 12, rao: -1n })
  })
})

describe('lists the chain stores', () => {
  it('reads numbers and flags', () => {
    expect(u16List('0x080100ffff')).toEqual([1, 65_535])
    expect(boolList('0x0c010001')).toEqual([true, false, true])
    expect(u64List('0x04ffffffffffffffff')).toEqual([2n ** 64n - 1n])
    expect(u16List(null)).toEqual([])
  })

  it.each([0, 63, 64, 16_383, 16_384, 70_000])('writes the length %i the way it is read', (n) => {
    const hex = [...compactOf(n)].map((b) => b.toString(16).padStart(2, '0')).join('')
    expect(boolList(`0x${hex}${'01'.repeat(n)}`)).toHaveLength(n)
  })
})

describe("a validator's own hidden weights", () => {
  const [a, b] = [`${'aa'.repeat(32)}`, `${'bb'.repeat(32)}`]
  const entry = (who: string, sealed: string) => `${who}${'01'.repeat(8)}08${sealed}${'02'.repeat(8)}`

  it('leave the list, and everybody else stays byte for byte', () => {
    const list = `0x0c${entry(a, '1111')}${entry(b, '2222')}${entry(a, '3333')}`
    expect(withoutSender(list, `0x${a}`)).toEqual({ raw: `0x04${entry(b, '2222')}`, removed: 2 })
    expect(withoutSender(list, `0x${'cc'.repeat(32)}`)).toEqual({ raw: list, removed: 0 })
    expect(withoutSender(`0x04${entry(a, '1111')}`, `0x${a}`)).toEqual({ raw: null, removed: 1 })
  })
})
