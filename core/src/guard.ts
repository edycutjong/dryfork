import { WsProvider } from '@polkadot/rpc-provider'

/** Public archive node. Everything we ask it is on the allowlist below. */
export const ARCHIVE = 'wss://archive.chain.opentensor.ai:443'

/** The only methods that may ever leave this machine. All of them read. */
export const READ_METHODS: ReadonlySet<string> = new Set([
  'state_getStorage',
  'state_queryStorageAt',
  'state_getKeysPaged',
  'state_getMetadata',
  'state_getRuntimeVersion',
  'chain_getBlockHash',
  'chain_getHeader',
  'chain_getBlock',
  'chain_getFinalizedHead',
  'system_properties',
  'system_chain',
])

export interface Upstream {
  send(method: string, params: unknown[]): Promise<any>
  disconnect?(): Promise<void>
  /** true: it may leave keys it does not hold out of an answer; they stay unknown */
  partial?: boolean | undefined
  /** true: answers come from a saved file and nothing is asked of a node */
  saved?: boolean | undefined
}

/** The chain has not produced this block, or the node no longer holds its state. Exit code 2. */
export class NoBlock extends Error {
  override name = 'NoBlock'
}
/** A request that would write to the real chain, or that nobody allowed. Exit code 5. */
export class RefusedUpstream extends Error {
  override name = 'RefusedUpstream'
}
/** A read was needed while working from a snapshot alone. Exit code 6. */
export class OfflineRead extends Error {
  override name = 'OfflineRead'
  /** the storage key nobody can answer for */
  key?: string | undefined
  constructor(message: string, key?: string) {
    super(message)
    this.key = key
  }
}
/** The public node stayed throttled or unreachable after waiting. Exit code 3. */
export class NodeUnavailable extends Error {
  override name = 'NodeUnavailable'
}

const THROTTLED = /work limit|rate limit|too many requests|\b429\b/i
const GONE = /state already discarded|unknown ?block|header was not found/i
const LOST = /disconnected|timeout|no response|not connected|websocket/i
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const MAX_IN_FLIGHT = 3
/** answers in a row before one more request may run beside the others; doubles each time the node objects */
const CALM = 8
const MAX_CALM = 256

export interface GuardOptions {
  endpoint?: string
  /** refuse every upstream read: used with a snapshot */
  offline?: boolean
  /** a ready connection, for tests */
  upstream?: Upstream
  onWait?: (seconds: number, reason: string) => void
  /** shortest pause after a throttle, in ms; doubles while the node stays busy, up to a minute */
  pause?: number
  /** give up when the node has not answered anything for this long, in ms */
  patience?: number
}

/**
 * The one door to the real chain. It lets through reads only, at most three at a time. When the node says it is
 * busy, every request waits as long as the node asked, and they go one at a time until it is calm again.
 * It never moves to another node to get around a limit.
 */
export class Guard {
  readonly endpoint: string
  readonly offline: boolean
  requests = 0
  throttled = 0
  /** storage names of the runtime in use, so that a missing key can be named in words */
  nameOf: ((key: string) => string | undefined) | undefined
  #upstream: Upstream | undefined
  #opening: Promise<Upstream> | undefined
  #active = 0
  #limit = MAX_IN_FLIGHT
  #answered = 0
  #calmAfter = CALM / 2
  #pauses = 0
  #resumeAt = 0
  /** when the node last answered, or when we began to ask */
  #answeredAt = 0
  #closed = false
  #queue: (() => void)[] = []
  #o: GuardOptions

  constructor(o: GuardOptions = {}) {
    this.#o = o
    this.endpoint = o.endpoint ?? ARCHIVE
    this.offline = o.offline ?? false
    this.#upstream = o.upstream
  }

  /** the upstream holds a part of the state and says so by leaving keys out */
  get partial(): boolean {
    return this.#upstream?.partial === true
  }

  /** what was read and from where, for the line that says what a run cost */
  get cost(): string {
    return this.#upstream?.saved ? 'from the saved state, network off' : `in ${this.requests} requests`
  }

  async send(method: string, params: unknown[]): Promise<any> {
    if (!READ_METHODS.has(method)) {
      throw new RefusedUpstream(`dryfork never sends "${method}" to the real chain: it only reads from it`)
    }
    if (this.offline)
      throw new OfflineRead(`not in the snapshot: ${method} ${JSON.stringify(params).slice(0, 200)}`)
    return this.#withPatience(method, params)
  }

  /** Requests still waiting fail; none opens a new connection. */
  async close(): Promise<void> {
    this.#closed = true
    await this.#upstream?.disconnect?.()
    this.#upstream = undefined
    this.#opening = undefined
  }

  async #withPatience(method: string, params: unknown[]): Promise<any> {
    if (!this.#active && !this.#queue.length) this.#answeredAt = Date.now()
    for (let i = 1; ; i++) {
      await this.#enter()
      try {
        for (let ms = this.#resumeAt - Date.now(); ms > 0; ms = this.#resumeAt - Date.now()) await sleep(ms)
        this.#checkPatience()
        const up = await this.#open()
        this.requests++
        const answer = await up.send(method, params)
        this.#answeredAt = Date.now()
        this.#calm()
        return answer
      } catch (e) {
        if (e instanceof OfflineRead) {
          const name = e.key && this.nameOf?.(e.key)
          throw name ? new OfflineRead(e.message.replace(e.key!, `${name} (${e.key})`), e.key) : e
        }
        const text = String((e as Error)?.message ?? e)
        if (GONE.test(text))
          throw new NoBlock(
            `${this.endpoint} does not hold the state of that block (${text.slice(0, 120)}). Past blocks need an archive node; the default, ${ARCHIVE}, is one`,
          )
        const busy = THROTTLED.test(text)
        if (e instanceof NodeUnavailable || (!busy && !LOST.test(text))) throw e
        if (busy) this.#slowDown(Number(/"retry_after_ms":\s*(\d+)/.exec(text)?.[1] ?? 0))
        else await sleep(Math.min(15_000, (this.#o.pause ?? 1000) * i))
      } finally {
        this.#leave()
      }
    }
  }

  /** One limit for all requests together: each waiting one fails at its turn, instead of starting its own count. */
  #checkPatience(): void {
    if (this.#closed) throw new NodeUnavailable('the connection was closed')
    const patience = this.#o.patience ?? 4 * 60_000
    if (Date.now() - this.#answeredAt <= patience) return
    throw new NodeUnavailable(`${this.endpoint} has not answered for ${Math.round(patience / 1000)} s`)
  }

  /** the node asked for a break: everybody waits, and one request at a time goes on after it */
  #slowDown(hint: number): void {
    this.throttled++
    this.#limit = 1
    this.#answered = 0
    if (this.#resumeAt > Date.now()) return // a request sent before this pause began
    this.#pauses++
    this.#calmAfter = Math.min(MAX_CALM, this.#calmAfter * 2)
    const ms = Math.max(hint, Math.min(60_000, (this.#o.pause ?? 1000) * 2 ** (this.#pauses - 1)))
    this.#resumeAt = Date.now() + ms
    this.#o.onWait?.(ms / 1000, 'the public node asked us to slow down')
  }

  /**
   * One answer does not make a busy node calm: the next pause gets shorter by one step, and one more request may run,
   * only after a whole streak of answers.
   */
  #calm(): void {
    if (!this.#pauses && this.#limit === MAX_IN_FLIGHT) return
    if (++this.#answered < this.#calmAfter) return
    this.#answered = 0
    if (this.#pauses) this.#pauses--
    if (this.#limit < MAX_IN_FLIGHT) {
      this.#limit++
      this.#leave(0)
    }
    // all calm again: the next time, the streak asked for starts small
    if (!this.#pauses && this.#limit === MAX_IN_FLIGHT) this.#calmAfter = CALM / 2
  }

  async #open(): Promise<Upstream> {
    if (this.#upstream) return this.#upstream
    this.#opening ??= (async () => {
      const ws = new WsProvider(this.endpoint, 3000, undefined, 60_000)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          ws.isReady,
          new Promise((_, no) => {
            timer = setTimeout(() => no(new Error('timeout while connecting')), 20_000)
          }),
        ])
      } catch (e) {
        this.#opening = undefined
        await ws.disconnect().catch(() => {})
        throw e
      } finally {
        clearTimeout(timer)
      }
      this.#upstream = ws as unknown as Upstream
      return this.#upstream
    })()
    return this.#opening
  }

  async #enter(): Promise<void> {
    if (this.#active < this.#limit) {
      this.#active++
      return
    }
    await new Promise<void>((r) => this.#queue.push(r))
  }

  /** give back a place and let in as many waiting requests as the limit allows */
  #leave(places = 1): void {
    this.#active -= places
    while (this.#active < this.#limit && this.#queue.length) {
      this.#active++
      this.#queue.shift()!()
    }
  }
}
