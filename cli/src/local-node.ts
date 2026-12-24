import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { APPLY_EXTRINSIC_ERROR, BuildBlockMode, inherentProviders } from '@acala-network/chopsticks-core'
import substrate from '@acala-network/chopsticks-core/rpc/substrate/index'
import type { Cache, Edit, Fork, Guard, Hex, Steps } from '@dryfork/core'
import {
  editOf,
  effective,
  finalizedHead,
  impersonate,
  largestValidator,
  loadNextBlock,
  OfflineRead,
  openFork,
  ownerOf,
  refusalIn,
  stored,
  toNumber,
  Unsafe,
  Usage,
  u16le,
  u64le,
} from '@dryfork/core'
import { hexToU8a, stringCamelCase, stringToU8a, u8aConcat, u8aToHex } from '@polkadot/util'
import { blake2AsU8a, decodeAddress } from '@polkadot/util-crypto'
import { WebSocketServer } from 'ws'
import { address, devKey } from './dev-wallet.ts'

export const LOOPBACK = '127.0.0.1'
/** where a real local node listens */
export const REAL_NODE_PORT = 9944
const FUNDS = 1_000_000_000_000n
const NOT_FOUND = -32601
/** the node's own code for a read its snapshot does not hold */
export const UNCOVERED = -32001

export interface NodeOptions {
  guard: Guard
  cache?: Cache | undefined
  netuid: number
  /** fork after this block; default: the newest finalized one */
  block?: number | undefined
  /** default: any free port */
  port?: number | undefined
  /** browser origins that may connect; none by default */
  origins?: readonly string[] | undefined
  onStep?: Steps | undefined
}

export interface AsResult {
  from: string
  call: string
  block: number
  error: string | null
}

/** where the subnet stands before a jump, and what was done to bring its epoch nearer */
export interface JumpStart {
  netuid: number
  head: number
  tempo: number
  /** the subnet hides weights until they are revealed, so the chain will not run its epoch early */
  hidden: boolean
  /** `trigger`: the owner asked for an epoch; `wait`: blocks are built until the subnet's own next one */
  route: 'trigger' | 'wait'
  /** why the chain refused the owner's `trigger_epoch`, when it did */
  refused: string | null
  /** blocks still to build, by the chain's own rule for when an epoch is due */
  blocksLeft: number
  /** block of the newest epoch already run; a jump is over when this changes */
  lastEpoch: number
}

export interface LocalNode {
  url: string
  port: number
  token: string
  netuid: number
  /** the fork's own genesis hash: a signature made for it is worth nothing on mainnet */
  genesis: Hex
  forkedAt: number
  spec: number
  edits: Edit[]
  f: Fork
  head(): number
  close(): Promise<void>
}

const isZero = (n: unknown): boolean => {
  const one = Array.isArray(n) && n.length === 1 ? n[0] : n
  return one === 0 || (typeof one === 'string' && /^0x0+$/.test(one))
}
const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code })

/** A chain of its own on this machine, started from mainnet's state, that btcli and the SDK take for a normal node. */
export async function startNode(o: NodeOptions): Promise<LocalNode> {
  const { guard, cache, netuid, onStep, origins = [] } = o
  if (o.port === REAL_NODE_PORT)
    throw new Unsafe(`port ${REAL_NODE_PORT} is where a real local node listens; dryfork never uses it`)
  const block = o.block ?? (await finalizedHead(guard)).number
  const f = await openFork({
    block,
    guard,
    ...(cache && { cache }),
    chain: { buildBlockMode: BuildBlockMode.Manual, inherentProviders: inherentProviders.slice(0, 1) },
  })
  const { chain } = f
  onStep?.(`forked mainnet after block ${block}, runtime ${f.spec}`)
  const token = randomBytes(24).toString('hex')
  const genesis = u8aToHex(blake2AsU8a(u8aConcat(stringToU8a('dryfork'), hexToU8a(f.hash)), 256))

  // state after the newest block, in one flat layer, for our own reads and for loading ahead
  const now = f.layer
  const edits: Edit[] = []
  const edit = async (label: string, key: Hex, value: Hex | null) => {
    if ((await stored(now, key)) === value) return
    edits.push(await editOf(f, now, label, key, value, 'both'))
    chain.head.pushStorageLayer().set(key as `0x${string}`, (value ?? 'Deleted') as any)
    now.apply([[key, value]])
  }
  await edit('own genesis hash', f.entry('System.BlockHash').key(new Uint8Array(4)), genesis)
  const alice = await devKey('Alice')
  const bob = await devKey('Bob')
  for (const [name, { publicKey }] of [
    ['Alice', alice],
    ['Bob', bob],
  ] as const) {
    const account = f.registry.createType('AccountInfo', {
      nonce: 0,
      providers: 1,
      data: { free: FUNDS },
    })
    await edit(`1,000 test TAO for ${name}`, f.entry('System.Account').key(publicKey), account.toHex())
  }

  let ready: Promise<unknown> = Promise.resolve()
  const loadAhead = () => {
    ready = loadNextBlock(f, { layer: now, block: chain.head.number }).catch((e) =>
      onStep?.(`could not load ahead, so the next block takes longer: ${e.message}`),
    )
  }
  await loadNextBlock(f)
  onStep?.(`loaded ${f.store.kv.size} values in ${guard.requests} requests`)
  await cache?.save(f.store).catch(() => {})

  const dropped = new Map<string, string>()
  chain.txPool.event.on(APPLY_EXTRINSIC_ERROR, ([tx, e]: [string, any]) => {
    dropped.set(tx, String(e?.message ?? e?.toString?.() ?? e))
  })
  // one thing at a time, in the order it was asked for: a call and its block must not meet another one's
  let queue: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = queue.then(work)
    queue = mine.catch(() => {})
    return mine
  }
  const newBlock = async () => {
    await ready
    const [height, failed] = [chain.head.number, f.store.failures.length]
    const b = await chain.newBlock()
    // the engine logs a block it could not build and goes on with the old one; whoever asked should hear why
    if (chain.head.number === height)
      throw f.store.failures[failed] ?? new Error('the runtime could not build this block')
    now.apply(Object.entries(await b.storageDiff()) as [Hex, Hex | null][])
    loadAhead()
    return b
  }
  /** a block for the waiting transactions, unless an earlier block took them all */
  const produce = () =>
    inTurn(async () => {
      if (chain.txPool.pendingExtrinsics.length) await newBlock()
    }).catch((e) => onStep?.(`a block could not be built: ${e.message}`))

  const who = async (name: string): Promise<Hex> => {
    if (name === 'owner') return ownerOf(f, now, netuid)
    const slot = /^(uid|coldkey):(\d+)$/.exec(name)
    if (slot) {
      const hotkey = await stored(now, f.entry('Keys').key(u16le(netuid), u16le(Number(slot[2]))))
      if (!hotkey) throw new Usage(`subnet ${netuid} has no slot ${slot[2]}`)
      if (slot[1] === 'uid') return hotkey
      return (await stored(now, f.entry('Owner').key(hexToU8a(hotkey)))) ?? hotkey
    }
    try {
      return u8aToHex(decodeAddress(name))
    } catch {
      throw new Usage(`"${name}" is not owner, uid:<slot>, coldkey:<slot> or an address`)
    }
  }

  /** the chain's rule for when a subnet's epoch is due, read from its own state */
  const standing = async () => {
    const sub = u16le(netuid)
    const read = async (name: string) => toNumber(await effective(f, now, name, sub))
    const [tempo, last, asked, since, hides, ran] = await Promise.all(
      [
        'Tempo',
        'LastEpochBlock',
        'PendingEpochAt',
        'BlocksSinceLastStep',
        'CommitRevealWeightsEnabled',
        'LastMechansimStepBlock',
      ].map(read),
    )
    const head = chain.head.number
    const due = Math.min(last! + tempo!, asked! > 0 ? asked! : Infinity, head + tempo! + 1 - since!)
    return { head, tempo: tempo!, hidden: hides !== 0, blocksLeft: Math.max(1, due - head), lastEpoch: ran! }
  }

  const control: Record<string, (p: any) => Promise<unknown>> = {
    dryfork_info: async () => ({ netuid, forkedAt: block, head: chain.head.number, genesis, edits }),
    /** one call as any key: no private key exists, only this fork's engine takes the placeholder signature */
    dryfork_as: async ({ from, call, args }: { from: string; call: string; args: unknown[] }) => {
      const sender = await who(from)
      const [pallet, method] = call.split('.').map((t) => stringCamelCase(t))
      const make = (await chain.head.meta).tx[pallet!]?.[method!]
      if (!make) throw new Usage(`this runtime has no call ${call}`)
      if (args.length !== make.meta.args.length)
        throw new Usage(
          `${call} takes ${make.meta.args.length} arguments: ${make.meta.args.map((a: any) => a.name).join(', ')}`,
        )
      let encoded: any
      try {
        encoded = make(...args)
      } catch (e) {
        throw new Usage(`${call} does not take these arguments: ${(e as Error).message}`)
      }
      const { tx, b, invalid } = await inTurn(async () => {
        await ready
        const tx = await impersonate(f, now, sender, encoded)
        try {
          await chain.submitExtrinsic(tx as `0x${string}`)
        } catch (e) {
          return { tx, invalid: JSON.stringify((e as any)?.toHuman?.() ?? e) }
        }
        return { tx, b: await newBlock() }
      })
      if (!b) return result(sender, call, `invalid transaction: ${invalid}`)
      const at = (await b.extrinsics).indexOf(tx as `0x${string}`)
      const events = await stored(now, f.entry('System.Events').key())
      return result(
        sender,
        call,
        at < 0 ? (dropped.get(tx) ?? 'the block did not take the transaction') : refusalIn(f, events, at),
      )
    },
    /**
     * Bring the next epoch nearer by the chain's own means only: where weights are not hidden, the owner's
     * `trigger_epoch`, which fires after the chain's freeze window. Never a write to the schedule.
     */
    dryfork_jump: async (): Promise<JumpStart> => {
      await ready
      const before = await standing()
      const freeze = toNumber(await effective(f, now, 'AdminFreezeWindow'))
      let refused: string | null = null
      let route: JumpStart['route'] = 'wait'
      // with a few blocks left anyway, asking would only be refused
      if (!before.hidden && before.blocksLeft > freeze + 1) {
        const asked = (await control.dryfork_as!({
          from: 'owner',
          call: 'subtensorModule.triggerEpoch',
          args: [netuid],
        })) as AsResult
        refused = asked.error
        if (!refused) route = 'trigger'
      }
      // the newest epoch is the one from before: the call's own block may not have run one
      return { netuid, ...(await standing()), lastEpoch: before.lastEpoch, route, refused }
    },
    /** one more block, with nobody's transaction but those already waiting */
    dryfork_block: async () => {
      await inTurn(newBlock)
      return standing()
    },
    /** let the published test key //Alice act for the owner, or set a validator's weights, by the chain's own means */
    dryfork_delegate: async ({ role }: { role: string }) => {
      const before = edits.length
      const as: { account: Hex; uid?: number } = { account: '0x' }
      if (role === 'owner') {
        as.account = await who('owner')
        const e = f.entry('Proxy.Proxies')
        const key = e.key(hexToU8a(as.account))
        const type = f.registry.createLookupType(e.valueTypeId)
        const old = await stored(now, key)
        const had: any = old ? f.registry.createType(type, hexToU8a(old)) : null
        const list = (had ? had[0].toJSON() : []) as { delegate: string }[]
        if (!list.some((d) => address(decodeAddress(d.delegate)) === address(alice.publicKey))) {
          const all = [...list, { delegate: address(alice.publicKey), proxyType: 'Owner', delay: 0 }]
          const value = f.registry.createType(type, [all, had ? had[1].toString() : 0])
          await edit("Alice may act for the owner (proxy type 'Owner')", key, value.toHex())
        }
      } else {
        const uid = /^uid:(\d+)$/.exec(role)?.[1] ?? (role === 'validator' ? '' : undefined)
        if (uid === undefined) throw new Usage('delegate takes owner, validator or uid:<slot>')
        as.uid = uid === '' ? await largestValidator(f, now, netuid) : Number(uid)
        as.account = await who(`uid:${as.uid}`)
        const key = f.entry('MechWeightDelegate').key(u16le(netuid), hexToU8a(as.account))
        await edit(`Alice may set the weights of slot ${as.uid}`, key, u8aToHex(alice.publicKey))
        const wait = f.entry('WeightsSetRateLimit').key(u16le(netuid))
        if (toNumber(await effective(f, now, 'WeightsSetRateLimit', u16le(netuid))))
          await edit('no wait between two sets of weights', wait, u8aToHex(u64le(0)))
      }
      return {
        ...as,
        account: address(as.account),
        alice: address(alice.publicKey),
        edits: edits.slice(before),
      }
    },
  }
  const result = (from: Hex, call: string, error: string | null): AsResult => ({
    from: address(from),
    call,
    block: chain.head.number,
    error,
  })

  const handlers = substrate as unknown as Record<string, (ctx: any, p: any[], subs: any) => Promise<unknown>>
  const answer = async (method: string, given: unknown, subs: unknown): Promise<unknown> => {
    if (method.startsWith('dryfork_')) {
      const [secret, params] = Array.isArray(given) ? given : []
      if (secret !== token) throw rpcError(NOT_FOUND, `${method} needs the token of this run`)
      const run = Object.hasOwn(control, method) ? control[method] : undefined
      if (!run) throw rpcError(NOT_FOUND, `Method not found: ${method}`)
      return run(params ?? {})
    }
    const name = method === 'account_nextIndex' ? 'system_accountNextIndex' : method
    let p = Array.isArray(given) ? given : []
    if (name === 'rpc_methods')
      return { version: 1, methods: [...Object.keys(handlers), 'account_nextIndex'].sort() }
    if (name === 'chain_getBlockHash' && isZero(p[0])) return genesis
    if (!Object.hasOwn(handlers, name)) throw rpcError(NOT_FOUND, `Method not found: ${method}`)
    // the SDK leaves out the 0x here
    if (name === 'state_call' && typeof p[1] === 'string' && !p[1].startsWith('0x'))
      p = [p[0], `0x${p[1]}`, ...p.slice(2)]
    const out = await handlers[name]!({ chain }, p, subs)
    // the engine answers null for a block it cannot load; a client then fails later with a message that says nothing
    if (name === 'state_getRuntimeVersion' && p[0] && !out)
      throw rpcError(
        UNCOVERED,
        `nothing is known here about block ${p[0]}. Offline, the snapshot holds nothing from before the fork: make one call on the fork first, or start it without --offline`,
      )
    if (name.startsWith('author_submit')) void produce()
    return out ?? null
  }

  const server = createServer((_, r) => r.writeHead(405).end())
  const sockets = new WebSocketServer({
    server,
    maxPayload: 1 << 27,
    // a web page can open a socket to this machine; browsers always name the page's origin
    verifyClient: ({ req }: { req: { headers: { origin?: string } } }) =>
      req.headers.origin === undefined || origins.includes(req.headers.origin),
  })
  // the server's own errors come back through here; the ones of starting are answered below
  sockets.on('error', () => {})
  sockets.on('connection', (ws) => {
    // a frame that is not WebSocket closes that one connection, not the node
    ws.on('error', () => ws.terminate())
    const open = new Map<string, (id: string) => void>()
    const send = (data: unknown) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(data))
    const subs = {
      subscribe: (method: string, id: string, stop: (id: string) => void = () => {}) => {
        open.set(id, stop)
        return (data: unknown) =>
          open.has(id) && send({ jsonrpc: '2.0', method, params: { result: data, subscription: id } })
      },
      unsubscribe: (id: string) => {
        open.get(id)?.(id)
        open.delete(id)
      },
    }
    ws.on('close', () => {
      for (const [id, stop] of open) stop(id)
      open.clear()
    })
    const one = async (q: any) => {
      const id = q?.id ?? null
      try {
        if (typeof q?.method !== 'string') throw rpcError(-32600, 'Invalid request')
        return { jsonrpc: '2.0', id, result: await answer(q.method, q.params, subs) }
      } catch (e: any) {
        const code =
          typeof e.code === 'number'
            ? e.code
            : e instanceof Usage
              ? -32602
              : e instanceof OfflineRead
                ? UNCOVERED
                : 1
        return { jsonrpc: '2.0', id, error: { code, message: String(e.message), data: e.data } }
      }
    }
    ws.on('message', async (raw) => {
      let q: unknown
      try {
        q = JSON.parse(String(raw))
      } catch {
        return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      }
      send(Array.isArray(q) ? await Promise.all(q.map(one)) : await one(q))
    })
  })
  await new Promise<void>((done, fail) => {
    server.once('error', (e: { code?: string; message: string }) =>
      fail(
        e.code === 'EADDRINUSE'
          ? new Usage(`port ${o.port} is in use; leave out --port for any free one`)
          : e,
      ),
    )
    server.listen(o.port ?? 0, LOOPBACK, done)
  })
  const { port } = server.address() as AddressInfo
  return {
    url: `ws://${LOOPBACK}:${port}`,
    port,
    token,
    netuid,
    genesis,
    forkedAt: block,
    spec: f.spec,
    edits,
    f,
    head: () => chain.head.number,
    close: async () => {
      for (const ws of sockets.clients) ws.terminate()
      sockets.close()
      await new Promise((r) => server.close(r))
    },
  }
}
