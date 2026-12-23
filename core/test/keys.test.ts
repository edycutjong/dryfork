import { hexToU8a } from '@polkadot/util'
import { describe, expect, it } from 'vitest'
import { compactAt, makeEntry, mechanismIndexes, toNumber, u16le, u64le } from '../src/keys.ts'

describe('storage keys', () => {
  it('builds keys mainnet uses', () => {
    // System.Account of the published development account Alice, as in the Substrate documentation
    const alice = '0xd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d'
    expect(makeEntry('System', 'Account', ['acct'], ['Blake2_128Concat']).key(hexToU8a(alice))).toBe(
      `0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9de1e86a9a8c739864cf3cc5ec2bea59f${alice.slice(2)}`,
    )
    expect(makeEntry('Timestamp', 'Now', [], []).key()).toBe(
      '0xf0c365c3cf59d671eb72da0e7a4113c49f1f0515f462cdcf84e0f1d6045dfcbb',
    )
  })

  it('refuses a key with a part missing: it would read a whole map as one value', () => {
    const e = makeEntry('SubtensorModule', 'Weights', ['mech', 'u16'], ['Identity', 'Identity'])
    expect(() => e.key(u16le(1))).toThrow('takes 2 key parts')
    expect(e.key(u16le(1), u16le(2)).startsWith(e.under(u16le(1)))).toBe(true)
  })

  it('gives each mechanism its own index', () => {
    expect(mechanismIndexes(120, 2)).toEqual([120, 4216])
    expect(mechanismIndexes(7, 0)).toEqual([7])
  })
})

describe('numbers', () => {
  it('reads little-endian values and counts an absent one as 0', () => {
    expect(toNumber('0x6801')).toBe(360)
    expect([toNumber(null), toNumber(undefined), toNumber('0x')]).toEqual([0, 0, 0])
    expect(toNumber(`0x${[...u64le(9_780_113)].map((b) => b.toString(16).padStart(2, '0')).join('')}`)).toBe(
      9_780_113,
    )
  })

  it('reads compact numbers of each length', () => {
    expect(compactAt(hexToU8a('0xfc'), 0)).toEqual([1, 63])
    expect(compactAt(hexToU8a('0x000101'), 1)).toEqual([3, 64])
    expect(compactAt(hexToU8a('0xfeffffff'), 0)).toEqual([4, 2 ** 30 - 1])
    expect(() => compactAt(hexToU8a('0x0300000040'), 0)).toThrow('too large')
  })
})
