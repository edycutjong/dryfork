import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OfflineRead, Unsafe, Usage } from '@dryfork/core'
import { WebSocket } from 'ws'
import { DEV_WALLET, writeDevWallet } from './dev-wallet.ts'
import { openFence } from './fence.ts'
import type { LocalNode } from './local-node.ts'
import { UNCOVERED } from './local-node.ts'

/** What a running local node leaves behind, so that other commands find it. Only this user can read it. */
export interface Running {
  url: string
  port: number
  token: string
  netuid: number
  pid: number
  genesis: string
  forkedAt: number
}

const folder = (): string => process.env.DRYFORK_RUN ?? join(homedir(), '.cache', 'dryfork', 'run')

export function announce(n: LocalNode): () => void {
  mkdirSync(folder(), { recursive: true, mode: 0o700 })
  const file = join(folder(), `${n.port}.json`)
  const { url, port, token, netuid, genesis, forkedAt } = n
  const running: Running = { url, port, token, netuid, pid: process.pid, genesis, forkedAt }
  writeFileSync(file, JSON.stringify(running), { mode: 0o600 })
  return () => rmSync(file, { force: true })
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as { code?: string }).code === 'EPERM'
  }
}

export function findRunning(port?: number): Running {
  const files = existsSync(folder()) ? readdirSync(folder()).filter((f) => f.endsWith('.json')) : []
  const nodes = files.flatMap((f): Running[] => {
    const n: Running = JSON.parse(readFileSync(join(folder(), f), 'utf8'))
    if (alive(n.pid)) return [n]
    rmSync(join(folder(), f), { force: true })
    return []
  })
  const wanted = port === undefined ? nodes : nodes.filter((n) => n.port === port)
  if (!wanted.length)
    throw new Usage(
      `no local node is running${port ? ` on port ${port}` : ''}: start one with "dryfork up --netuid <n>"`,
    )
  if (wanted.length > 1)
    throw new Usage(
      `${wanted.length} local nodes are running: say which with --port ${wanted.map((n) => n.port).join(' or ')}`,
    )
  return wanted[0]!
}

/** one of dryfork's own calls to its running node */
export function control<T>(
  n: Pick<Running, 'url' | 'token'>,
  method: string,
  params: object = {},
): Promise<T> {
  return new Promise((done, fail) => {
    const ws = new WebSocket(n.url)
    ws.on('error', (e) => fail(new Error(`the local node does not answer: ${e.message}`)))
    ws.on('open', () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [n.token, params] })))
    ws.on('close', () => fail(new Error('the local node closed the connection')))
    ws.on('message', (raw) => {
      const { result, error } = JSON.parse(String(raw))
      if (error)
        fail(
          error.code === -32602
            ? new Usage(error.message)
            : error.code === UNCOVERED
              ? new OfflineRead(error.message)
              : new Error(error.message),
        )
      else done(result)
      ws.terminate()
    })
  })
}

/** options of btcli that could take a program away from its fork, or to a real key */
const NETWORKS = ['--network', '--networks', '--chain', '--url', '--rpc-url', '--extension-bridge', '-n']
const FALLBACKS = ['--fallback-endpoints', '--archive-endpoints']
const WALLETS = ['--wallet-path', '--wallet.path', '-p']
const NAMES = [
  '--wallet',
  '--wallet.name',
  '--wallet-name',
  '--pq-wallet-name',
  '--wallet-hotkey',
  '-w',
  '-H',
]
const BTCLI = /(^|\/)btcli(\.exe)?$|^bittensor(\.cli.*)?$/
/** each of these signs with a key that is not the test wallet's, or opens a store of real ones */
const REAL_KEYS =
  /^--(signer|signer-address|ledger|ledger-.+|extension-.+|macos-password|keychain-password|wallet-password.*|pq-wallet-password.*)$/
const isPython = (program: string) => /^(python|pypy)[\d.]*(\.exe)?$/.test(basename(program))
/** Python flags that skip the start-up files, alone or inside a group such as -IBu */
const skipsStartup = (args: readonly string[]): string | undefined => {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (!a.startsWith('-') || a === '-' || a.startsWith('--')) return undefined
    const cut = a.search(/[cmWX]/)
    if (/[SEI]/.test(cut < 0 ? a : a.slice(0, cut))) return a
    if (/[cm]/.test(a)) return undefined
    if (/[WX]$/.test(a)) i++
  }
  return undefined
}

/** Refuses a command that names another network, a wallet elsewhere or a real signer. */
export function checkCommand(command: readonly string[], url: string): void {
  if (!command[0])
    throw new Usage('run needs a command after "--", for example: dryfork run -- btcli subnets list')
  // Python can also be started by another program, such as uv or a shell
  const shell = /^(ba|z|da|k|fi)?sh$/.test(basename(command[0]))
  const words = shell ? command.flatMap((a) => a.split(/[\s;&|()"']+/).filter(Boolean)) : command
  words.forEach((word, i) => {
    const flag = isPython(word) && skipsStartup(words.slice(i + 1))
    if (flag)
      throw new Unsafe(
        `"${word} ${flag}" skips Python's start-up files, and with them the guard that keeps this program on its fork`,
      )
  })
  // the options of any other program are its own business: the guard and the empty home cover those
  if (!words.some((w) => BTCLI.test(w))) return
  // short options written together, as in -yp, would slip a wallet or a network past the checks below. Only
  // what follows btcli in its own part of a shell line: "| sort -rn" is another program's
  const parts = shell ? command.flatMap((a) => a.split(/[;&|()]+/)).map((a) => a.split(/[\s"']+/)) : [command]
  for (const part of parts) {
    const at = part.findIndex((w) => BTCLI.test(w))
    const together =
      at < 0 ? undefined : part.slice(at + 1).find((w) => /^-(?![npwH])[A-Za-z]+[npwH]/.test(w))
    if (together)
      throw new Unsafe(`${together}: inside "dryfork run", write each short option of btcli on its own`)
  }
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    // --name=value, --name value, -n value and -nvalue are all the same to btcli
    const [, name, inline] =
      /^(--[^=]+)=(.*)$/s.exec(word) ?? /^(-[npwH])=?(.+)$/s.exec(word) ?? ([word, word, undefined] as const)
    const value = inline ?? words[i + 1] ?? ''
    if (NETWORKS.includes(name!) && value !== url)
      throw new Unsafe(`${name} ${value}: inside "dryfork run" a program may only use its fork, ${url}`)
    if (FALLBACKS.includes(name!) && value !== 'none')
      throw new Unsafe(`${name} ${value}: a second endpoint would be the real chain`)
    if (WALLETS.includes(name!))
      throw new Unsafe(
        `${name} ${value}: dryfork does not open a wallet of yours. A real key has no place on a fork; use the test wallet "${DEV_WALLET}"`,
      )
    if (NAMES.includes(name!) && /[/\\~]/.test(value))
      throw new Unsafe(
        `${name} ${value}: a wallet is named here, not a path. The test wallet is "${DEV_WALLET}"`,
      )
    if (REAL_KEYS.test(name!))
      throw new Unsafe(
        `${name}: this signs with a real key. On the fork, use the test wallet "${DEV_WALLET}"`,
      )
  }
}

const PYTHON = /(^|\/)(python|pypy)[\d.]*$/
/** a script started through its first line can carry the same flags */
function checkFirstLine(program: string): { python: boolean } {
  const found = program.includes('/')
    ? resolve(program)
    : (process.env.PATH ?? '')
        .split(delimiter)
        .map((d) => join(d, program))
        .find((p) => existsSync(p))
  if (!found || !existsSync(found)) throw new Usage(`there is no program called ${program}`)
  const first = readFileSync(found).subarray(0, 512).toString('latin1').split('\n')[0]!
  if (!first.startsWith('#!') || !/python|pypy/.test(first)) return { python: PYTHON.test(program) }
  const words = first.split(/\s+/)
  const flag = skipsStartup(words.slice(words.findIndex((w) => /(python|pypy)[\d.]*$/.test(w)) + 1))
  if (flag)
    throw new Unsafe(
      `${found} starts Python with ${flag}, which skips the guard. Run it as: dryfork run -- python ${found}`,
    )
  return { python: true }
}

const STARTUP = ['../../python/src/dryfork/startup', '../python/src/dryfork/startup']
  .map((p) => fileURLToPath(new URL(p, import.meta.url)))
  .find(existsSync)

export function safeEnvironment(
  n: Pick<Running, 'url' | 'port'>,
  home: string,
  report: string,
  from: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(from)) if (v !== undefined && !/^(BT_|DRYFORK_)/i.test(k)) env[k] = v
  // version managers look for themselves under HOME
  const old = from.HOME ?? homedir()
  for (const [name, at] of [
    ['PYENV_ROOT', '.pyenv'],
    ['PYTHONUSERBASE', '.local'],
  ] as const)
    if (!env[name] && existsSync(join(old, at))) env[name] = join(old, at)
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    PYTHONPATH: [STARTUP, env.PYTHONPATH].filter(Boolean).join(delimiter),
    DRYFORK_ALLOW: `127.0.0.1:${n.port}`,
    DRYFORK_REPORT: report,
    BT_NETWORK: n.url,
    BT_CHAIN_ENDPOINT: n.url,
    BT_FALLBACK_ENDPOINTS: 'none',
    BT_ARCHIVE_ENDPOINTS: 'none',
  }
}

/**
 * Start a program with a home of its own and a test wallet in it. The system's fence holds it, and all it starts, to its
 * fork. Python's own guard works inside the fence too: it names what was refused. Where the system has no fence, only
 * Python is held, and for any other program this is said before it starts.
 */
export async function runGuarded(
  command: readonly string[],
  n: Running,
  { fenced = true }: { fenced?: boolean } = {},
): Promise<number> {
  checkCommand(command, n.url)
  // without the hook's folder a program would start unguarded: refuse rather than warn
  if (!STARTUP) throw new Unsafe('the Python guard is missing from this install, so nothing is started')
  const { python } = checkFirstLine(command[0]!)
  const home = mkdtempSync(join(tmpdir(), 'dryfork-home-'))
  const fence = fenced ? await openFence(n.port, home) : undefined
  if (fence && !python) console.error(`dryfork: ${fence.by} holds ${command[0]} to this fork, ${n.url}`)
  if (!fence && !python)
    console.error(
      `dryfork: ${command[0]} is not a Python program${fenced ? ' and this system offers no fence' : ''}: only Python that it starts is guarded, and it can reach any address itself`,
    )
  try {
    await writeDevWallet(home)
    const report = join(home, 'guard.txt')
    const env = safeEnvironment(n, home, report)
    const [program, ...args] = fence ? fence.wrap(command) : command
    const child = spawn(program!, args, { env, stdio: 'inherit' })
    const code = await new Promise<number>((done, fail) => {
      child.on('error', fail)
      child.on('exit', (c) => done(c ?? 1))
    })
    const lines = existsSync(report) ? readFileSync(report, 'utf8').split('\n').filter(Boolean) : []
    if (!lines.includes('loaded') && (python || !fence))
      console.error(
        'dryfork: this program is not guarded: no Python guard reported in, so it was free to reach any address',
      )
    const refused = new Set(lines.filter((l) => l !== 'loaded'))
    for (const line of refused) console.error(`dryfork: ${line}`)
    // a program may catch the refusal and end well; it still tried to leave its fork.
    // Python that never reported in ran unguarded: that is not a pass either
    return refused.size || (python && !lines.includes('loaded')) ? 5 : code
  } finally {
    fence?.close()
    rmSync(home, { recursive: true, force: true })
  }
}
