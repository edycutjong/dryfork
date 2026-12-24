import { encodeAddress } from '@polkadot/util-crypto'
import { expect, it } from 'vitest'
import { ss58 } from '../src/view/ss58.ts'

it('writes an account the way wallets and explorers do', () => {
  const keys = ['00'.repeat(32), 'ff'.repeat(32), `${'00'.repeat(5)}${'a7'.repeat(27)}`]
  for (let i = 1; i < 60; i++)
    keys.push(
      Array.from({ length: 32 }, (_, k) => ((i * 37 + k * 101) % 256).toString(16).padStart(2, '0')).join(''),
    )
  for (const key of keys) expect(ss58(`0x${key}`)).toBe(encodeAddress(`0x${key}`, 42))
})
