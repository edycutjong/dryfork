import { describe, expect, it } from 'vitest'
import { bumpOf, nextVersion } from '../../scripts/release.ts'

describe('the next version, from the commits', () => {
  it.each([
    ['feat: ten saved subnets', 'minor'],
    ['feat(cli): --no-fence', 'minor'],
    ['fix: a busy node is asked again', 'patch'],
    ['perf(core): one read fewer', 'patch'],
    ['feat!: the report has a new shape', 'major'],
    ['refactor(core)!: exit code 5 is now 6', 'major'],
    ['fix: x\n\nBREAKING CHANGE: the report has a new shape', 'major'],
    ['docs: the guide', undefined],
    ['chore(release): v0.2.0', undefined],
    ['a sentence without a type', undefined],
    // a word in the text is not a type, and neither is a type without its colon and space
    ['docs: say what feat: means', undefined],
    ['docs: x\n\nfeat: only quoted in the body', undefined],
    ['feature: not a type', undefined],
  ])('%j asks for %s', (message, bump) => expect(bumpOf(message)).toBe(bump))

  it('takes the largest step asked for, and resets what is below it', () => {
    expect(nextVersion('0.1.4', ['fix: a', 'feat: b', 'docs: c'])).toBe('0.2.0')
    expect(nextVersion('0.1.4', ['fix: a', 'fix: b'])).toBe('0.1.5')
    expect(nextVersion('0.9.9', ['feat!: a', 'feat: b'])).toBe('1.0.0')
  })

  it('releases nothing when no commit asks for it', () => {
    expect(nextVersion('0.1.0', ['docs: a', 'Bump x (#4)', ''])).toBeUndefined()
    expect(nextVersion('0.1.0', [])).toBeUndefined()
  })
})
