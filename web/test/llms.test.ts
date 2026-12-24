import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('llms.txt', () => {
  it('is the same file in the repository and on the page', () => {
    expect(read('../public/llms.txt')).toBe(read('../../llms.txt'))
  })
})
