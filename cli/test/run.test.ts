import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { writeDevWallet } from '../src/dev-wallet.ts'
import { openFence } from '../src/fence.ts'
import { checkCommand, safeEnvironment } from '../src/run.ts'

// every test here starts real programs, which can take more than the usual 5 s on a busy machine
vi.setConfig({ testTimeout: 30_000 })

const FENCE = await openFence(1, mkdtempSync(join(tmpdir(), 'dryfork-fence-')))
FENCE?.close()
const URL_ = 'ws://127.0.0.1:5000'
const refused = (command: string) => () => checkCommand(command.split(' '), URL_)

describe('the test wallet', () => {
  it('can be written again over itself', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dryfork-wallet-'))
    await writeDevWallet(home)
    const file = join(home, '.bittensor', 'wallets', 'alice', 'coldkey')
    const first = readFileSync(file, 'utf8')
    writeFileSync(file, `${first}${' '.repeat(200)}`) // longer than what replaces it
    await expect(writeDevWallet(home)).resolves.toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe(first)
  })

  it.each([['other hotkeys only', 'miner1']])('is not added to a folder with %s', async (_, hotkey) => {
    const home = mkdtempSync(join(tmpdir(), 'dryfork-wallet-'))
    const folder = join(home, '.bittensor', 'wallets', 'alice')
    mkdirSync(join(folder, 'hotkeys'), { recursive: true })
    writeFileSync(join(folder, 'hotkeys', hotkey), 'theirs')
    await expect(writeDevWallet(home)).rejects.toMatchObject({ name: 'Unsafe' })
    expect(() => readFileSync(join(folder, 'coldkey'))).toThrow()
  })

  it('is never written through a link', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dryfork-wallet-'))
    const folder = join(home, '.bittensor', 'wallets', 'alice')
    mkdirSync(folder, { recursive: true })
    symlinkSync(join(home, 'elsewhere'), join(folder, 'coldkey'))
    await expect(writeDevWallet(home)).rejects.toMatchObject({ name: 'Unsafe' })
    expect(() => readFileSync(join(home, 'elsewhere'))).toThrow()
  })

  it.each([
    ['another key', '{"ss58Address":"5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty"}'],
    ['an encrypted key file', '$NACL not JSON'],
  ])('is never written over %s, and nothing else is written either', async (_, theirs) => {
    const home = mkdtempSync(join(tmpdir(), 'dryfork-wallet-'))
    const folder = join(home, '.bittensor', 'wallets', 'alice')
    mkdirSync(join(folder, 'hotkeys'), { recursive: true })
    writeFileSync(join(folder, 'hotkeys', 'default'), theirs)
    await expect(writeDevWallet(home)).rejects.toMatchObject({ name: 'Unsafe' })
    expect(readFileSync(join(folder, 'hotkeys', 'default'), 'utf8')).toBe(theirs)
    expect(() => readFileSync(join(folder, 'coldkey'))).toThrow()
  })
})

describe('a command for the fork', () => {
  it.each([
    'btcli --network finney subnets list',
    'btcli --network=finney subnets list',
    'btcli subnets list --chain wss://entrypoint-finney.opentensor.ai:443',
    'python -m btcli --network test subnets list',
    'btcli --fallback-endpoints wss://example.com x',
    'btcli wallet list --wallet-path /Users/me/.bittensor/wallets',
    'btcli wallet list -p ~/.bittensor/wallets',
    'btcli tx transfer -w ../../real',
    'btcli tx transfer --signer extension',
    'btcli tx transfer --signer ledger',
    'btcli tx transfer --ledger',
    'btcli tx transfer --macos-password',
    'btcli -nfinney subnets list',
    'btcli wallet list -p/Users/me/.bittensor/wallets',
    'btcli tx transfer -w/real/wallet',
    'btcli wallet list -yp /Users/me/.bittensor/wallets',
    'btcli subnets list -yn finney',
    'btcli wallet list --wallet.name /real/wallet',
    'python -m bittensor.cli.main --network finney subnets list',
    'env A=1 B=2 C=3 btcli --network finney subnets list',
    'uv run python -I x.py',
    'python -S x.py',
    'python3.12 -E x.py',
    'python -I x.py',
    'python -uBI x.py',
    '/usr/bin/python3 -W ignore -S x.py',
  ])('%s is refused', (command) => {
    expect(refused(command)).toThrow(expect.objectContaining({ name: 'Unsafe' }))
  })

  it('is refused inside a shell line too', () => {
    const line = (text: string) => () => checkCommand(['bash', '-c', text], URL_)
    expect(line('cd x && btcli wallet list --wallet-path /real')).toThrow('does not open a wallet')
    expect(line('python -E x.py')).toThrow('start-up files')
    expect(line('btcli subnets list | head')).not.toThrow()
    expect(line('btcli subnets list | sort -rn | grep -in alpha')).not.toThrow()
    expect(line('echo x | btcli wallet list -yp /real')).toThrow('on its own')
  })

  it.each([
    `btcli --network ${URL_} subnets list`,
    'btcli --fallback-endpoints none subnets list',
    'btcli tx transfer -w alice --dest 5F',
    'python -c print("-S")',
    'python x.py -S -I --network finney',
    'python -m pytest -I',
  ])('%s may run', (command) => {
    expect(refused(command)).not.toThrow()
  })
})

describe('the environment of a guarded program', () => {
  it('inherits nothing of the user’s Bittensor settings, and has a home of its own', () => {
    const env = safeEnvironment({ url: URL_, port: 5000 }, '/tmp/h', '/tmp/r', {
      PATH: '/bin',
      HOME: '/Users/me',
      BT_WALLET_PATH: '/Users/me/.bittensor/wallets',
      BT_NETWORK: 'finney',
      DRYFORK_ALLOW: '127.0.0.1:9944',
      MINE: 'kept',
    })
    expect(env).toMatchObject({
      HOME: '/tmp/h',
      BT_NETWORK: URL_,
      BT_FALLBACK_ENDPOINTS: 'none',
      BT_ARCHIVE_ENDPOINTS: 'none',
      DRYFORK_ALLOW: '127.0.0.1:5000',
      MINE: 'kept',
    })
    expect(env.BT_WALLET_PATH).toBeUndefined()
  })
})

const PYTHON = spawnSync('python3', ['-c', 'import sys; print(sys.version_info >= (3, 9))'], {
  encoding: 'utf8',
})
describe.skipIf(PYTHON.stdout?.trim() !== 'True')('dryfork run, with a server in place of the fork', () => {
  const seen: number[] = []
  const servers = [0, 1].map((i) =>
    createServer((s) => {
      seen.push(i)
      s.destroy()
    }),
  )
  let ports: number[]
  const runs = mkdtempSync(join(tmpdir(), 'dryfork-test-'))
  beforeAll(async () => {
    ports = await Promise.all(
      servers.map(
        (s) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as any).port))),
      ),
    )
    const node = {
      url: `ws://127.0.0.1:${ports[0]}`,
      port: ports[0],
      token: 't',
      netuid: 1,
      pid: process.pid,
    }
    writeFileSync(join(runs, `${ports[0]}.json`), JSON.stringify(node))
  })
  afterAll(() => {
    for (const s of servers) s.close()
  })
  const run = (...command: string[]) => runWith([], ...command)
  const runWith = (options: string[], ...command: string[]) =>
    new Promise<{ code: number | null; out: string; err: string }>((done) => {
      const bin = fileURLToPath(new URL('../src/bin.ts', import.meta.url))
      const child = spawn(process.execPath, [bin, 'run', ...options, '--', ...command], {
        env: { ...process.env, DRYFORK_RUN: runs, BT_WALLET_PATH: '/secret/wallets' },
      })
      let [out, err] = ['', '']
      child.stdout.on('data', (d) => (out += d))
      child.stderr.on('data', (d) => (err += d))
      child.on('exit', (code) => done({ code, out, err }))
    })
  const connect = (port: number | string) =>
    `import socket; socket.create_connection(("127.0.0.1", ${port}), 5); print("reached")`

  it('lets a program reach its fork', async () => {
    const r = await run('python3', '-c', connect(ports[0]!))
    expect(r).toMatchObject({ code: 0, out: 'reached\n' })
    expect(r.err).not.toContain('not guarded')
  })

  it('stops it before another port of this machine, and says so', async () => {
    seen.length = 0
    const r = await run('python3', '-c', connect(ports[1]!))
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(`refused a connection to 127.0.0.1:${ports[1]}`)
    expect(seen).toEqual([])
  })

  // the port of a real local node: a recorder stands in for it, unless one runs on this machine
  it('never lets it reach 127.0.0.1:9944', async () => {
    let reached = 0
    const node = createServer((s) => {
      reached++
      s.destroy()
    })
    const ours = await new Promise<boolean>((done) => {
      node.once('error', () => done(false))
      node.listen(9944, '127.0.0.1', () => done(true))
    })
    const r = await run('python3', '-c', connect(9944))
    expect(r.code).toBe(5)
    expect(r.err).toContain('refused a connection to 127.0.0.1:9944')
    expect(r.err).not.toContain('not guarded')
    expect(reached).toBe(0)
    if (ours) node.close()
  })

  it('stops it before a public host', async () => {
    const r = await run(
      'python3',
      '-c',
      'import socket; socket.create_connection(("entrypoint-finney.opentensor.ai", 443), 5)',
    )
    expect(r.err).toContain('refused a lookup of entrypoint-finney.opentensor.ai')
  })

  it('gives it a test wallet, and not the path of the user’s', async () => {
    const r = await run(
      'python3',
      '-c',
      'import os, pathlib; print(os.environ.get("BT_WALLET_PATH")); print([p.name for p in pathlib.Path.home().joinpath(".bittensor/wallets").iterdir()])',
    )
    expect(r.out).toBe("None\n['alice']\n")
  })

  it('is exit 5 even when the program catches the refusal', async () => {
    const code = `import socket\ntry:\n  socket.create_connection(("127.0.0.1", ${ports[1]}), 5)\nexcept OSError: pass`
    expect((await run('python3', '-c', code)).code).toBe(5)
  })

  it('says when no guard reported in and there is no fence', async () => {
    expect((await runWith(['--no-fence'], '/bin/echo', 'hi')).err).toContain('this program is not guarded')
  })

  describe.skipIf(!FENCE)('any other program, held by the system', () => {
    const dial = (port: number) =>
      `require('node:net').connect(${port},'127.0.0.1').on('connect',()=>{console.log('reached');process.exit()}).on('error',(e)=>{console.log(e.code);process.exit(4)})`

    it('reaches its fork', async () => {
      const r = await run('node', '-e', dial(ports[0]!))
      expect(r).toMatchObject({ code: 0, out: 'reached\n' })
      expect(r.err).toContain('to this fork')
    })

    it.each([
      ['a program', (p: number) => ['node', '-e', dial(p)]],
      [
        'what a shell starts with an empty environment',
        (p: number) => ['sh', '-c', `env -i "${process.execPath}" -e "${dial(p)}"`],
      ],
    ])('stops %s before another port', async (_, command) => {
      seen.length = 0
      const r = await run(...command(ports[1]!))
      expect(r.code).toBe(4)
      expect(r.out).not.toContain('reached')
      expect(seen).toEqual([])
    })

    it('stops it before a public address, and the same program leaves without the fence', async () => {
      // an address of the documentation range: nothing answers there, so the free run may only time out
      const code = `const s=require('node:net').connect(80,'192.0.2.1');s.on('error',(e)=>{console.log(e.code);process.exit()});setTimeout(()=>{console.log('sent');process.exit()},1500)`
      expect((await run('node', '-e', code)).out).toMatch(/^(EPERM|ENETUNREACH)\n$/)
      expect((await runWith(['--no-fence'], 'node', '-e', code)).out).not.toMatch(/EPERM/)
    }, 30_000) // two programs, one after the other, and the second waits

    it('passes on its exit code', async () => {
      expect((await run('sh', '-c', 'exit 7')).code).toBe(7)
    })
  })

  it('does not pass a Python program that never reported a guard', async () => {
    // the hook is told to report nowhere: the program runs well, and nothing says it was guarded
    const code = 'import os; os.remove(os.environ["DRYFORK_REPORT"])'
    const r = await run('python3', '-c', code)
    expect(r.err).toContain('this program is not guarded')
    expect(r.code).toBe(5)
  })

  it('passes on the exit code, and has its own for a refusal', async () => {
    expect((await run('python3', '-c', 'raise SystemExit(3)')).code).toBe(3)
    expect((await run('python3', '-I', '-c', '1')).code).toBe(5)
  }, 30_000) // two Python programs, one after the other: slow when the whole suite runs beside them
})
