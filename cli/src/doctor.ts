import { statfs } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { Guard } from '@dryfork/core'
import { finalizedHead } from '@dryfork/core'

export const NODE_NEEDED = '22.18.0'
/** the state, runtimes and snapshots of a few subnets */
export const DISK_NEEDED = 2 * 1024 ** 3

export interface Check {
  name: string
  status: 'ok' | 'warn' | 'fail'
  found: string
  /** what to do about it */
  next?: string
}

const atLeast = (have: string, need: string): boolean => {
  const [a, b] = [have, need].map((v) => v.replace(/^v/, '').split('.').map(Number))
  for (let i = 0; i < 3; i++) if (a![i] !== b![i]) return (a![i] ?? 0) > (b![i] ?? 0)
  return true
}

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`

export interface DoctorInput {
  guard: Guard
  /** how often the guard has been told to wait, and why */
  waits: string[]
  node?: string
  freeBytes?: number
  /** how long to give the node before calling it unreachable, ms */
  within?: number
}

/** Look at what usually goes wrong before it does: the Node version, the disk, and what the public node says. */
export async function diagnose(o: DoctorInput): Promise<Check[]> {
  const version = o.node ?? process.versions.node
  const checks: Check[] = [
    atLeast(version, NODE_NEEDED)
      ? { name: 'Node', status: 'ok', found: version }
      : {
          name: 'Node',
          status: 'fail',
          found: `${version}, older than ${NODE_NEEDED}`,
          next: `install Node ${NODE_NEEDED} or newer (for example: nvm install 22)`,
        },
  ]
  const disk = async () => {
    const s = await statfs(homedir())
    return s.bavail * s.bsize
  }
  const free = o.freeBytes ?? (await disk())
  checks.push(
    free >= DISK_NEEDED
      ? { name: 'free disk', status: 'ok', found: gb(free) }
      : {
          name: 'free disk',
          status: 'warn',
          found: `${gb(free)}, the cache of a few subnets needs about ${gb(DISK_NEEDED)}`,
          next: 'free some space, or run with --no-cache (every run then reads everything again)',
        },
  )
  const started = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const head = await Promise.race([
      finalizedHead(o.guard),
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error('no answer in time')), o.within ?? 20_000)
      }),
    ])
    const seconds = (Date.now() - started) / 1000
    checks.push(
      o.waits.length
        ? {
            name: 'public node',
            status: 'warn',
            found: `throttling us: asked to wait ${o.waits.length} time${o.waits.length === 1 ? '' : 's'} (${o.waits.at(-1)})`,
            next: 'wait a few minutes, or use the bundled snapshot: dryfork what-if --netuid 114 --split owner=18,validator=41,miner=rest --offline',
          }
        : {
            name: 'public node',
            status: 'ok',
            found: `${o.guard.endpoint} answered in ${seconds.toFixed(1)} s, finalized block ${head.number}`,
          },
    )
  } catch (e) {
    checks.push({
      name: 'public node',
      status: 'fail',
      found: `${o.guard.endpoint}: ${(e as Error).message}`,
      next: 'check the network, or use --endpoint <another archive node>, or --offline with the bundled snapshot',
    })
  } finally {
    clearTimeout(timer)
  }
  return checks
}

export const describeChecks = (checks: Check[]): string =>
  checks
    .map(
      (c) =>
        `${c.status === 'ok' ? 'ok  ' : c.status === 'warn' ? 'warn' : 'FAIL'}  ${c.name}: ${c.found}${c.next ? `\n      -> ${c.next}` : ''}`,
    )
    .join('\n')

/** 0 all well or only warnings, 3 the node cannot be reached, 1 this machine cannot run dryfork */
export const doctorCode = (checks: Check[]): number => {
  const failed = checks.filter((c) => c.status === 'fail')
  if (!failed.length) return 0
  return failed.every((c) => c.name === 'public node') ? 3 : 1
}
