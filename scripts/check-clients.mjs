// btcli and the SDK, as published, against a local fork: what they can do there, and that nothing leaves this machine.
// usage: node scripts/check-clients.mjs <folder of a Python with bittensor installed>   (needs the archive node)
import { spawn, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TypeRegistry } from '@polkadot/types'
import { hexToU8a, u8aToHex } from '@polkadot/util'
import { cryptoWaitReady, signatureVerify } from '@polkadot/util-crypto'
import { WebSocket } from 'ws'
import { Guard, lastEpoch } from '../core/src/index.ts'

const [bin = '.venv/bin', netuid = '114'] = process.argv.slice(2)
const [btcli, python] = ['btcli', 'python'].map((p) => join(bin, p))
const BOB = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty'
const MAINNET = '0x2f0555cc76fc2840a25a6ea3b9637146806f1f44b090c175ffde2a7e5ab36c03'
const env = { ...process.env, LOG_LEVEL: 'error', BT_WALLET_PATH: '/not/for/you' }
const cli = ['cli/src/bin.ts']
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}${ok ? '' : `\n${detail}`}`)
}
const dryfork = (...args) => {
  const r = spawnSync(process.execPath, [...cli, ...args], { env, encoding: 'utf8', timeout: 180_000 })
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr }
}
// The chain refuses an owner's change in the last blocks before an epoch. Fork soon after the last one, so that no run lands there.
const guard = new Guard()
const last = await lastEpoch(guard, Number(netuid))
await guard.close()
const at = String(Math.min(last.head, last.block + 20))
const start = async () => {
  const child = spawn(process.execPath, [...cli, 'up', '--netuid', netuid, '--at', at], { env })
  let said = ''
  await new Promise((done, fail) => {
    child.stdout.on('data', (d) => {
      said += d
      if (said.includes('Ctrl+C')) done()
    })
    child.stderr.on('data', (d) => (said += d))
    child.on('exit', () => fail(new Error(`the node did not start: ${said}`)))
  })
  return { child, url: /ws:\S+/.exec(said)[0] }
}
const ask = (url, method, params = []) =>
  new Promise((done, fail) => {
    const ws = new WebSocket(url)
    ws.on('error', fail)
    ws.on('open', () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })))
    ws.on('message', (raw) => {
      done(JSON.parse(String(raw)).result)
      ws.terminate()
    })
  })
await cryptoWaitReady()
const node = await start()
// the log names the client that was tried
console.log(`btcli ${spawnSync(btcli, ['--version'], { encoding: 'utf8' }).stdout.trim()}`)

/** does the newest block's last transaction carry a signature for this fork, and only for it? */
const signature = async (who) => {
  const { block } = await ask(node.url, 'chain_getBlock')
  const registry = new TypeRegistry()
  const { Metadata } = await import('@polkadot/types')
  registry.setMetadata(new Metadata(registry, await ask(node.url, 'state_getMetadata')))
  const tx = registry.createType('Extrinsic', hexToU8a(block.extrinsics.at(-1)), { version: 4 })
  const { specVersion, transactionVersion } = await ask(node.url, 'state_getRuntimeVersion')
  const era = tx.era
  const valid = async (genesisHash) => {
    // a mortal transaction also signs the hash of the block its life begins with
    const number = Number(block.header.number) - 1
    const birth = era.isMortalEra ? era.asMortalEra.birth(number) : 0
    const blockHash = birth ? await ask(node.url, 'chain_getBlockHash', [birth]) : genesisHash
    const payload = registry.createType(
      'ExtrinsicPayload',
      {
        address: tx.signer.toString(),
        blockHash,
        blockNumber: birth,
        era: era.toHex(),
        genesisHash,
        method: tx.method.toHex(),
        nonce: tx.nonce.toHex(),
        signedExtensions: registry.signedExtensions,
        specVersion: registry.createType('u32', specVersion).toHex(),
        tip: tx.tip.toHex(),
        transactionVersion: registry.createType('u32', transactionVersion).toHex(),
        version: 4,
        metadataHash: null,
        mode: 0,
      },
      { version: 4 },
    )
    const signed = payload.toU8a({ method: true })
    return signatureVerify(signed, tx.signature.toU8a(), u8aToHex(tx.signer.toU8a().slice(-32))).isValid
  }
  const genesis = await ask(node.url, 'chain_getBlockHash', [0])
  const [here, there] = [await valid(genesis), await valid(MAINNET)]
  check(
    `${who}: its signature is valid for the fork and not for mainnet`,
    here && !there,
    `fork ${here}, mainnet ${there}`,
  )
}

try {
  const owner = JSON.parse(dryfork('delegate', 'owner', '--json').out).account
  const validator = JSON.parse(dryfork('delegate', 'validator', '--json').out).account
  let r = dryfork(
    'run',
    '--',
    btcli,
    '--json',
    'tx',
    'transfer',
    '-w',
    'alice',
    '--dest',
    BOB,
    '--amount-tao',
    '1.5',
    '--no-mev-shield',
    '-y',
  )
  check('btcli sends test TAO', r.code === 0 && /"success": true/.test(r.out), r.all)
  check('btcli: the guard reported in', !r.err.includes('not guarded'), r.err)
  await signature('btcli')
  const set = [
    'tx',
    'set-hyperparameter',
    '--netuid',
    netuid,
    '--name',
    'activity_cutoff_factor',
    '--value',
    '2000',
    '-w',
    'alice',
    '--no-mev-shield',
    '-y',
  ]
  r = dryfork('run', '--', btcli, '--json', ...set)
  check('btcli: a stranger cannot change a setting', r.code !== 0 || /"success": false/.test(r.out), r.all)
  r = dryfork('run', '--', btcli, '--json', ...set, '--proxy-for', owner)
  check('btcli changes a setting for the owner', r.code === 0 && /"success": true/.test(r.out), r.all)
  r = dryfork('run', '--', btcli, '--json', 'subnets', 'hyperparameters', netuid)
  check(
    'btcli reads that setting back from the fork',
    r.code === 0 && /activity_cutoff_factor[^\d]{1,40}2000\b/s.test(r.out),
    r.all,
  )
  r = dryfork('run', '--', btcli, '--json', 'subnets', 'list')
  check('btcli lists the subnets', r.code === 0 && r.out.includes('"netuid"'), r.all)
  r = dryfork('as', 'owner', '--', 'adminUtils.sudoSetTempo', netuid, '360')
  check(
    'dryfork as: a call as the owner, without a key',
    r.code === 0 && r.out.includes('went through'),
    r.all,
  )
  r = dryfork('run', '--', python, 'scripts/check_sdk.py', netuid, validator, BOB)
  check('SDK reads, sends, and sets weights', r.code === 0 && r.out.includes('all done'), r.all)
  check('SDK: the guard reported in', !r.err.includes('not guarded'), r.err)
  await signature('SDK')
  r = dryfork(
    'run',
    '--',
    python,
    '-c',
    'import bittensor as bt; bt.Subtensor().read("subnet_hyperparameters", netuid=1); print("REACHED")',
  )
  check(
    'a bare Subtensor() is stopped before it leaves',
    r.code !== 0 && !r.out.includes('REACHED') && r.err.includes('refused a lookup'),
    r.all,
  )

  // the node dies in the middle of a program; where each would go then is in check-escape.mjs
  for (const [name, ...command] of [
    ['btcli', btcli, 'subnets', 'list'],
    [
      'SDK',
      python,
      '-c',
      'import os, time, bittensor as bt\nc = bt.Subtensor(network=os.environ["BT_NETWORK"])\nfor i in range(200):\n  c.read("subnet_hyperparameters", netuid=1); time.sleep(0.2)\nprint("REACHED")',
    ],
  ]) {
    // a node of its own: one that has answered the same question before is done too soon
    const here = await start()
    const port = new URL(here.url).port
    const child = spawn(process.execPath, [...cli, 'run', '--port', port, '--', ...command], { env })
    let all = ''
    child.stdout.on('data', (d) => (all += d))
    child.stderr.on('data', (d) => (all += d))
    const done = new Promise((ok) => child.on('exit', ok))
    // kill it once the program has begun to talk
    await new Promise((ok) => setTimeout(ok, name === 'btcli' ? 2500 : 5000))
    const early = child.exitCode !== null
    here.child.kill('SIGKILL')
    let hung = false
    const limit = setTimeout(() => {
      hung = true
      child.kill('SIGKILL')
    }, 120_000)
    const code = await done
    clearTimeout(limit)
    check(
      `${name}: with its node killed half way, it fails and reaches nothing`,
      !early && !hung && code !== 0 && !all.includes('REACHED') && !all.includes('not guarded'),
      `early ${early}, hung ${hung}, exit ${code}\n${all}`,
    )
  }
} finally {
  node.child.kill('SIGKILL')
}
const version = spawnSync(python, ['-c', 'import importlib.metadata as m; print(m.version("bittensor"))'], {
  encoding: 'utf8',
}).stdout.trim()
writeFileSync(
  'evidence/clients.json',
  `${JSON.stringify({ bittensor: version, date: new Date().toISOString(), results }, null, 1)}\n`,
)
process.exit(results.every((x) => x.ok) ? 0 : 1)
