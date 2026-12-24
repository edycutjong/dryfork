import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { main } from '../src/main.ts'
import { SERVED_SUBNETS, servedAt } from '../src/snapshots.ts'

const DATA = fileURLToPath(new URL('../../web/public/data/', import.meta.url))

/** one command, with what it printed */
async function run(...args: string[]) {
  const out: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((s) => void out.push(String(s)))
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    return { code: await main(args), out: out.join('\n') }
  } finally {
    log.mockRestore()
    error.mockRestore()
  }
}

describe('the state the page serves, pulled once and used with the network off', () => {
  let server: Server
  let from: string
  const folder = mkdtempSync(join(tmpdir(), 'dryfork-pull-'))
  beforeAll(async () => {
    vi.stubEnv('DRYFORK_SNAPSHOTS', folder)
    server = createServer((req, res) => {
      try {
        res.end(readFileSync(join(DATA, new URL(req.url!, 'http://x').pathname)))
      } catch {
        res.writeHead(404).end()
      }
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    from = `http://127.0.0.1:${(server.address() as AddressInfo).port}/13`
  })
  afterAll(() => {
    vi.unstubAllEnvs()
    server.close()
  })

  it('says which command to run before the state is there', async () => {
    await expect(
      run('what-if', '--netuid', '13', '--set', 'epoch_consensus=null', '--offline'),
    ).rejects.toThrow('dryfork snapshot pull --netuid 13')
  })

  it('knows where the subnets of the page are served, each with its files, and no other', () => {
    const data = new URL('../../web/public/data/', import.meta.url)
    const there = readdirSync(data).filter(
      (f) => /^\d+$/.test(f) && existsSync(new URL(`${f}/state.bin.gz`, data)),
    )
    expect(there.map(Number).sort((a, b) => a - b)).toEqual([...SERVED_SUBNETS].sort((a, b) => a - b))
    for (const n of SERVED_SUBNETS) expect(servedAt(n)?.split('/').at(-1)).toBe(String(n))
    expect(servedAt(2)).toBeUndefined()
  })

  it('answers with the network off after the pull, and refuses what the small file does not hold', async () => {
    expect((await run('snapshot', 'pull', '--netuid', '13', '--from', from)).code).toBe(0)
    const split = await run(
      ...['what-if', '--netuid', '13', '--split', 'owner=18,validator=41,miner=rest', '--offline', '--json'],
    )
    expect(split.code).toBe(0)
    const { control } = JSON.parse(split.out)
    expect(control.entries).toBeGreaterThan(100)
    expect(control.equal).toBe(control.entries)
    await expect(
      run('what-if', '--netuid', '13', '--set', 'liquid_alpha_enabled=on', '--offline'),
    ).rejects.toThrow(/does not hold the key .* and the network is off/)
  }, 300_000)
})
