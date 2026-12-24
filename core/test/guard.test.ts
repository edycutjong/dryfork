import { describe, expect, it } from 'vitest'
import { Guard, NodeUnavailable, OfflineRead, READ_METHODS, RefusedUpstream } from '../src/guard.ts'
import { FakeNode } from './fake.ts'

/** Every method of a Substrate node that writes, signs, or changes the node. */
const WRITES = [
  'author_submitExtrinsic',
  'author_submitAndWatchExtrinsic',
  'author_insertKey',
  'author_rotateKeys',
  'author_rotateKeysWithOwner',
  'author_removeExtrinsic',
  'author_unwatchExtrinsic',
  'author_unwatchExtrinsicUpdate',
  'author_pendingExtrinsics',
  'author_hasKey',
  'author_hasSessionKeys',
  'transactionWatch_v1_submitAndWatch',
  'transaction_v1_broadcast',
  'eth_sendRawTransaction',
  'eth_sendTransaction',
  'system_addReservedPeer',
  'offchain_localStorageSet',
  'state_call',
  'system_dryRun',
]

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('the door to the real chain', () => {
  it.each(WRITES)('refuses %s before it reaches the node', async (method) => {
    const node = new FakeNode()
    const guard = new Guard({ upstream: node })
    await expect(guard.send(method, ['0x00'])).rejects.toThrow(RefusedUpstream)
    expect(node.log).toEqual([])
    expect(guard.requests).toBe(0)
  })

  it('has nothing on its list that could write', () => {
    for (const m of READ_METHODS) expect(m).toMatch(/^(state|chain)_(get|query)|^system_(chain|properties)$/)
  })

  it('refuses a listed method written with other capitals or spaces', async () => {
    const guard = new Guard({ upstream: new FakeNode() })
    for (const m of ['STATE_GETSTORAGE', ' state_getStorage', 'state_getStorage\n', '']) {
      await expect(guard.send(m, [])).rejects.toThrow(RefusedUpstream)
    }
  })

  it('reads nothing when offline', async () => {
    const node = new FakeNode()
    await expect(new Guard({ upstream: node, offline: true }).send('chain_getHeader', [])).rejects.toThrow(
      OfflineRead,
    )
    expect(node.log).toEqual([])
  })

  it('never has more than three requests in flight', async () => {
    let now = 0
    let most = 0
    const upstream = {
      async send() {
        most = Math.max(most, ++now)
        await new Promise((r) => setTimeout(r, 5))
        now--
      },
    }
    const guard = new Guard({ upstream })
    await Promise.all(Array.from({ length: 20 }, () => guard.send('chain_getHeader', [])))
    expect(most).toBe(3)
    expect(guard.requests).toBe(20)
  })

  it('waits when the node is busy, then asks the same node again', async () => {
    let calls = 0
    const waits: number[] = []
    const guard = new Guard({
      pause: 1,
      onWait: (s) => waits.push(s),
      upstream: {
        async send() {
          if (++calls < 3) throw new Error('-32004: RPC work limit exceeded')
          return 'ok'
        },
      },
    })
    expect(await guard.send('chain_getHeader', [])).toBe('ok')
    expect(guard.throttled).toBe(2)
    expect(waits[1]).toBeGreaterThan(waits[0]!)
  })

  it('does not forget a busy node after one answer: the next pause is longer', async () => {
    const answers = [false, true, false, true]
    const waits: number[] = []
    const guard = new Guard({
      pause: 4,
      onWait: (s) => waits.push(s),
      upstream: {
        async send() {
          if (!answers.shift()) throw new Error('-32004: RPC work limit exceeded')
          return 'ok'
        },
      },
    })
    await guard.send('chain_getHeader', [])
    await guard.send('chain_getHeader', [])
    expect(waits).toEqual([0.004, 0.008])
  })

  it('shortens the pause again after a streak of answers', async () => {
    let refuse = 1
    const waits: number[] = []
    const guard = new Guard({
      pause: 4,
      onWait: (s) => waits.push(s),
      upstream: {
        async send() {
          if (refuse-- > 0) throw new Error('-32004: RPC work limit exceeded')
          return 'ok'
        },
      },
    })
    for (let i = 0; i < 20; i++) await guard.send('chain_getHeader', [])
    refuse = 1
    await guard.send('chain_getHeader', [])
    expect(waits).toEqual([0.004, 0.004])
  })

  it('waits at least as long as the node asks, and sends one request at a time after that', async () => {
    let active = 0
    let most = 0
    let refused = false
    let resumed = 0
    const start = Date.now()
    const upstream = {
      async send() {
        if (!refused) {
          refused = true
          throw new Error('RPC work limit exceeded: {"retry_after_ms":60}')
        }
        resumed ||= Date.now() - start
        most = Math.max(most, ++active)
        await new Promise((r) => setTimeout(r, 1))
        active--
      },
    }
    const guard = new Guard({ upstream, pause: 1 })
    await guard.send('chain_getHeader', [])
    expect(resumed).toBeGreaterThanOrEqual(59)
    await Promise.all(Array.from({ length: 6 }, () => guard.send('chain_getHeader', [])))
    expect(most).toBe(1)
    await Promise.all(Array.from({ length: 40 }, () => guard.send('chain_getHeader', [])))
    expect(most).toBe(3)
  })

  it('brings back requests that were refused together one at a time', async () => {
    let refusals = 3
    let active = 0
    let most = 0
    const upstream = {
      async send() {
        const refuse = refusals-- > 0
        if (!refuse) most = Math.max(most, ++active)
        await new Promise((r) => setTimeout(r, 2))
        if (refuse) throw new Error('RPC work limit exceeded')
        active--
      },
    }
    const guard = new Guard({ upstream, pause: 1 })
    await Promise.all([1, 2, 3].map(() => guard.send('chain_getHeader', [])))
    expect(most).toBe(1)
    expect(guard.throttled).toBe(3)
  })

  it.each([
    ['busy', '429 Too Many Requests'],
    ['silent', 'No response received from RPC endpoint in 60s'],
  ])('gives up on a node that stays %s, once for all waiting requests', async (_, message) => {
    let calls = 0
    const upstream = {
      async send() {
        calls++
        throw new Error(message)
      },
    }
    const guard = new Guard({ upstream, pause: 5, patience: 60 })
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => guard.send('chain_getHeader', [])),
    )
    for (const r of results) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(NodeUnavailable)
    expect(calls).toBeLessThan(40)
  })

  it('works again when the node comes back after it gave up', async () => {
    let down = true
    const upstream = {
      async send() {
        if (down) throw new Error('429')
        return 'ok'
      },
    }
    const guard = new Guard({ upstream, pause: 1, patience: 10 })
    await expect(guard.send('chain_getHeader', [])).rejects.toThrow(NodeUnavailable)
    down = false
    expect(await guard.send('chain_getHeader', [])).toBe('ok')
  })

  it('stops waiting requests when it is closed', async () => {
    let calls = 0
    const upstream = {
      async send() {
        calls++
        await sleep(5)
      },
    }
    const guard = new Guard({ upstream })
    const all = Array.from({ length: 10 }, () => guard.send('chain_getHeader', []))
    await sleep(1)
    await guard.close()
    const results = await Promise.allSettled(all)
    expect(results.filter((r) => r.status === 'rejected').length).toBe(7)
    expect(calls).toBe(3)
  })

  it('passes on an error that waiting cannot fix, and frees its place', async () => {
    let calls = 0
    const upstream = {
      async send() {
        calls++
        throw new Error('unknown block')
      },
    }
    const guard = new Guard({ upstream })
    for (let i = 0; i < 5; i++)
      await expect(guard.send('chain_getHeader', [])).rejects.toThrow('unknown block')
    expect(calls).toBe(5)
  })
})
