import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A fence the operating system holds: every program inside it, in any language, and every program those start, can connect
 * to one port of this machine and to nothing else.
 *
 * macOS: a sandbox profile (`sandbox-exec`, part of the system). Linux: a network namespace of its own (`unshare`), in
 * which there is no network at all; one relay carries that one port in through a socket file.
 */
export interface Fence {
  /** how it is held, for the line printed before a program starts */
  by: string
  wrap(command: readonly string[]): string[]
  close(): void
}

const SANDBOX = '/usr/bin/sandbox-exec'
/** socket files in the temporary folder stay open: programs talk to their own children through them */
const profile = (port: number) =>
  `(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:${port}") (remote unix-socket (subpath ${JSON.stringify(realpathSync(tmpdir()))})))`

/** runs inside the namespace: loopback up, the relay listening, then the program */
const INSIDE = `
const { spawn, spawnSync } = require('node:child_process')
const { connect, createServer } = require('node:net')
const [port, door, ...command] = process.argv.slice(1)
const up = spawnSync('ip', ['link', 'set', 'lo', 'up'])
if (up.status !== 0) { console.error('dryfork: loopback did not come up inside the fence'); process.exit(5) }
const relay = createServer((a) => {
  const b = connect(door)
  a.on('error', () => b.destroy()); b.on('error', () => a.destroy())
  a.pipe(b); b.pipe(a)
})
relay.listen(Number(port), '127.0.0.1', () => {
  if (!command.length) process.exit(0)
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit' })
  child.on('error', (e) => { console.error('dryfork: ' + e.message); process.exit(1) })
  child.on('exit', (c) => process.exit(c ?? 1))
})`

const works = (command: string[]): boolean =>
  spawnSync(command[0]!, command.slice(1), { stdio: 'ignore', timeout: 10_000 }).status === 0

/** The fence of this system, tried once before it is trusted; undefined where the system has none or forbids it. */
export async function openFence(
  port: number,
  folder: string,
  system: NodeJS.Platform = process.platform,
): Promise<Fence | undefined> {
  if (system === 'darwin') {
    const wrap = (c: readonly string[]) => [SANDBOX, '-p', profile(port), ...c]
    if (!existsSync(SANDBOX) || !works(wrap(['/usr/bin/true']))) return undefined
    return { by: 'the macOS sandbox', wrap, close: () => {} }
  }
  if (system !== 'linux') return undefined
  const door = join(folder, 'fork.sock')
  const wrap = (c: readonly string[]) => [
    'unshare',
    '--user',
    '--map-root-user',
    '--net',
    '--',
    process.execPath,
    '-e',
    INSIDE,
    '--',
    String(port),
    door,
    ...c,
  ]
  if (!works(wrap([]))) return undefined
  const relay = createServer((a) => {
    const b = connect(port, '127.0.0.1')
    a.on('error', () => b.destroy())
    b.on('error', () => a.destroy())
    a.pipe(b)
    b.pipe(a)
  })
  await new Promise<void>((ok, fail) => {
    relay.on('error', fail)
    relay.listen(door, ok)
  })
  return { by: 'a Linux network namespace', wrap, close: () => relay.close() }
}
