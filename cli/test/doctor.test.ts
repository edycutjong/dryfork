import { Guard } from '@dryfork/core'
import { describe, expect, it } from 'vitest'
import { describeChecks, diagnose, doctorCode } from '../src/doctor.ts'

/** a node that answers the two reads a finalized head takes; `busy` says first how long to wait */
const node = (busy = 0) => {
  let refused = 0
  return {
    send: async (method: string) => {
      if (refused < busy) {
        refused++
        throw new Error('429 Too Many Requests "retry_after_ms": 1')
      }
      return method === 'chain_getFinalizedHead' ? '0xab' : { number: '0x10' }
    },
  }
}
const run = async (input: { node?: string; freeBytes?: number; busy?: number; down?: boolean }) => {
  const waits: string[] = []
  const upstream = input.down ? { send: () => new Promise<never>(() => {}) } : node(input.busy)
  const guard = new Guard({ upstream, onWait: (_, why) => waits.push(why), pause: 1 })
  return diagnose({
    guard,
    waits,
    node: input.node ?? '24.1.0',
    freeBytes: input.freeBytes ?? 50 * 1024 ** 3,
    within: 200,
  })
}
const statuses = (checks: Awaited<ReturnType<typeof run>>) => checks.map((c) => `${c.name} ${c.status}`)

describe('doctor', () => {
  it('passes on a machine that can run dryfork', async () => {
    const checks = await run({})
    expect(statuses(checks)).toEqual(['Node ok', 'free disk ok', 'public node ok'])
    expect(doctorCode(checks)).toBe(0)
  })

  it('finds an old Node, and says which version to install', async () => {
    const checks = await run({ node: '22.17.9' })
    expect(statuses(checks)[0]).toBe('Node fail')
    expect(describeChecks(checks)).toContain('22.18.0')
    expect(doctorCode(checks)).toBe(1)
  })

  it('finds a full disk, as a warning', async () => {
    const checks = await run({ freeBytes: 300 * 1024 ** 2 })
    expect(statuses(checks)[1]).toBe('free disk warn')
    expect(doctorCode(checks)).toBe(0)
  })

  it('finds a throttled node, and offers the bundled snapshot', async () => {
    const checks = await run({ busy: 2 })
    expect(statuses(checks)[2]).toBe('public node warn')
    expect(describeChecks(checks)).toContain('--offline')
  })

  it('gives up on a node that does not answer, with its own exit code', async () => {
    const checks = await run({ down: true })
    expect(statuses(checks)[2]).toBe('public node fail')
    expect(doctorCode(checks)).toBe(3)
  })
})
