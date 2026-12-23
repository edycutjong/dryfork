import { fileURLToPath } from 'node:url'
import { Guard, stored } from '@dryfork/core'
import { createTestKeyring } from '@polkadot/keyring'
import { u8aToHex } from '@polkadot/util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { address, devKey } from '../src/dev-wallet.ts'
import type { LocalNode } from '../src/local-node.ts'
import { startNode } from '../src/local-node.ts'
import { main } from '../src/main.ts'
import { control } from '../src/run.ts'
import { readSnapshot } from '../src/snapshots.ts'

const { manifest, snapshot } = await readSnapshot(
  fileURLToPath(new URL('../../snapshots/114/', import.meta.url)),
)
const { netuid, block } = manifest
const MAINNET = '0x2f0555cc76fc2840a25a6ea3b9637146806f1f44b090c175ffde2a7e5ab36c03'

describe('with the network off, on the real state of subnet 114', () => {
  const offline = async (...args: string[]) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const code = await main([...args, '--netuid', String(netuid), '--offline', '--json'])
      return { code, report: JSON.parse(log.mock.calls[0]![0]) }
    } finally {
      log.mockRestore()
      err.mockRestore()
    }
  }

  it('answers what a split does, and fails the build when somebody loses too much', async () => {
    const { code, report } = await offline(
      'what-if',
      '--split',
      'owner=18,validator=41,miner=rest',
      '--fail-if-loss',
      '10%',
    )
    expect(code).toBe(7)
    expect(report.control).toMatchObject({ entries: 440, equal: 440, misses: [] })
    expect(report.slots.filter((s: any) => s.moved && s.after < s.before)).toHaveLength(10)
    expect(report.edits.length).toBeGreaterThan(0)
  }, 120_000)

  it('repeats the epoch and finds mainnet’s own values', async () => {
    const { code, report } = await offline('prove', '--block', String(block))
    expect(code).toBe(0)
    expect(report).toMatchObject({ verdict: 'equal', entries: 440, equal: 440 })
  }, 120_000)
})

describe('the local node', () => {
  let node: LocalNode
  beforeAll(async () => {
    node = await startNode({ guard: new Guard({ upstream: snapshot }), netuid, block: block - 1 })
  }, 120_000)
  afterAll(() => node?.close())

  const ask = (method: string, params: unknown = [], options = {}) =>
    new Promise<any>((done, fail) => {
      const ws = new WebSocket(node.url, options)
      ws.on('error', fail)
      ws.on('open', () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })))
      ws.on('message', (raw) => {
        done(JSON.parse(String(raw)))
        ws.terminate()
      })
    })

  it('listens on this machine only, never on 9944', async () => {
    expect(node.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/)
    expect(node.port).not.toBe(9944)
    const start = startNode({
      guard: new Guard({ upstream: snapshot }),
      netuid,
      block: block - 1,
      port: 9944,
    })
    await expect(start).rejects.toMatchObject({ name: 'Unsafe' })
  })

  it('refuses a web page, its own calls without the token, and the engine’s writing calls', async () => {
    await expect(ask('system_chain', [], { origin: 'https://example.com' })).rejects.toThrow('401')
    for (const params of [[], ['wrong', {}], {}])
      expect((await ask('dryfork_as', params)).error.message).toContain('needs the token')
    expect((await ask('dev_setStorage', [[]])).error).toMatchObject({ code: -32601 })
    expect(
      (await ask('rpc_methods')).result.methods.filter((m: string) => /^(dev|dryfork)_/.test(m)),
    ).toEqual([])
  })

  it('survives a broken frame, and says when a port is taken', async () => {
    const { connect } = await import('node:net')
    await new Promise<void>((done) => {
      const s = connect(node.port, '127.0.0.1', () => {
        s.write(
          `GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${Buffer.from('the sample nonce').toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        )
        s.once('data', () => s.write(Buffer.from([0xff, 0xff, 0xff, 0xff])))
      })
      s.on('close', () => done())
      s.on('error', () => {})
    })
    expect((await ask('system_chain')).result).toBeDefined()
    const { port } = node
    const taken = startNode({ guard: new Guard({ upstream: snapshot }), netuid, block: block - 1, port })
    await expect(taken).rejects.toMatchObject({ name: 'Usage' })
  }, 120_000)

  it('has a genesis hash of its own', async () => {
    expect((await ask('chain_getBlockHash', [0])).result).toBe(node.genesis)
    expect(node.genesis).not.toBe(MAINNET)
    expect(node.edits[0]!.label).toBe('own genesis hash')
  })

  it('runs a call as the owner without a key, and gives the chain’s own answer to anybody else', async () => {
    const call = { call: 'adminUtils.sudoSetBondsPenalty', args: [netuid, 1] }
    expect(await control(node, 'dryfork_as', { from: 'owner', ...call })).toMatchObject({ error: null })
    const { publicKey } = await devKey('Bob')
    const r = await control<any>(node, 'dryfork_as', { from: address(publicKey), ...call })
    expect(r.error).toBe('BadOrigin')
    const key = node.f.entry('BondsPenalty').key(new Uint8Array([netuid, 0]))
    expect(await node.f.chain.head.get(key as `0x${string}`)).toBe('0x0100')
    expect(await stored(node.f.layer, key)).toBe('0x0100')
  }, 120_000)

  it('lets the test wallet act for the owner by the chain’s own proxy entry', async () => {
    const r = await control<any>(node, 'dryfork_delegate', { role: 'owner' })
    expect(r.edits).toHaveLength(1)
    const alice = u8aToHex((await devKey('Alice')).publicKey).slice(2)
    expect(r.edits[0].after).toContain(alice)
    expect((await control<any>(node, 'dryfork_delegate', { role: 'owner' })).edits).toHaveLength(0)
  })

  // the last one: signatures are random, so block hashes after it are too, and a block may then read what nobody recorded
  it('takes a transaction signed for this fork, and refuses one signed for mainnet', async () => {
    const { registry, chain } = node.f
    const pair = await devKey('Alice')
    const alice = createTestKeyring({ type: 'sr25519' }).getPair(address(pair.publicKey))
    const send = async (genesisHash: string) => {
      const { specVersion, transactionVersion } = await chain.head.runtimeVersion
      const call = (await chain.head.meta).tx.system!.remark!('0x01')
      const tx: any = registry.createType('Extrinsic', call)
      const nonce = (await ask('system_accountNextIndex', [address(pair.publicKey)])).result
      tx.sign(alice, {
        blockHash: genesisHash,
        genesisHash,
        nonce,
        runtimeVersion: { specVersion, transactionVersion } as any,
      })
      return ask('author_submitExtrinsic', [tx.toHex()])
    }
    expect((await send(MAINNET)).error).toBeDefined()
    expect((await send(node.genesis)).result).toMatch(/^0x/)
  }, 120_000)

  it('names what a block lacked, instead of blaming the transaction', async () => {
    const call = { from: 'owner', call: 'adminUtils.sudoSetBondsPenalty', args: [netuid, 2] }
    const answers: string[] = []
    // the snapshot holds what the first few blocks read
    for (let i = 0; i < 6 && !answers.at(-1)?.startsWith('lacks'); i++)
      answers.push(
        await control<any>(node, 'dryfork_as', call).then(
          (r) => r.error ?? 'fine',
          (e) => `lacks: ${e.message}`,
        ),
      )
    expect(answers.at(-1)).toContain('the snapshot does not hold the key')
    expect(answers.join()).not.toContain('did not take')
  }, 120_000)
})
