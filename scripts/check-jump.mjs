// `dryfork jump` on a live fork of subnet 114, through the command line as a user runs it: the owner changes a
// setting, the next epoch is brought nearer by the chain's own trigger_epoch, and the change must be in place in the
// epoch's own block. Writes evidence/jump.json. Takes about ten blocks' time; needs the public archive node.
// usage: node scripts/check-jump.mjs
import { spawn, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { u8aToHex } from '@polkadot/util'
import { WebSocket } from 'ws'
import { mapPrefix, u16le } from '../core/src/keys.ts'

const netuid = 114
const cli = 'cli/src/bin.ts'
const fail = (why) => {
  console.error(`FAILED: ${why}`)
  process.exitCode = 1
}
const dryfork = (...args) => {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 1_800_000 })
  if (r.status !== 0) throw new Error(`dryfork ${args.join(' ')} gave ${r.status}: ${r.stderr}`)
  return r
}
const child = spawn(process.execPath, [cli, 'up', '--netuid', String(netuid)])
let said = ''
await new Promise((done, stop) => {
  child.stdout.on('data', (d) => {
    said += d
    if (said.includes('Ctrl+C')) done()
  })
  child.stderr.on('data', (d) => (said += d))
  child.on('exit', () => stop(new Error(`the node did not start: ${said}`)))
})
const url = /ws:\S+/.exec(said)[0]
const port = url.split(':').at(-1)
const ask = (method, params = []) =>
  new Promise((done, stop) => {
    const ws = new WebSocket(url)
    ws.on('error', stop)
    ws.on('open', () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })))
    ws.on('message', (raw) => {
      done(JSON.parse(String(raw)).result)
      ws.terminate()
    })
  })
const key = u8aToHex(mapPrefix('SubtensorModule', 'SubnetEpochConsensus')) + u8aToHex(u16le(netuid)).slice(2)
/** 0 is Yuma, the value when nothing is stored; 1 is Null */
const modeAt = async (block) =>
  Number((await ask('state_getStorage', [key, await ask('chain_getBlockHash', [block])])) ?? 0)

try {
  const started = Date.now()
  const changed = JSON.parse(
    dryfork(
      'as',
      'owner',
      '--json',
      '--port',
      port,
      '--',
      'adminUtils.sudoSetEpochConsensus',
      `${netuid}`,
      'Null',
    ).stdout,
  )
  const run = dryfork('jump', '--json', '--port', port)
  const jumped = JSON.parse(run.stdout)
  const result = {
    netuid,
    changeCall: 'adminUtils.sudoSetEpochConsensus Null',
    changeBlock: changed.block,
    route: jumped.route,
    blocksToBuild: Number(/(\d+) blocks? to build/.exec(run.stderr)?.[1]),
    epochBlock: jumped.epochBlock,
    modeBeforeChange: await modeAt(changed.block - 1),
    modeInEpochBlock: await modeAt(jumped.epochBlock),
    seconds: Math.round((Date.now() - started) / 1000),
    measured: new Date().toISOString(),
  }
  console.log(JSON.stringify(result, null, 2))
  if (result.route !== 'trigger') fail('the owner could not ask for the epoch')
  if (result.modeBeforeChange !== 0 || result.modeInEpochBlock !== 1) fail('the change was not in place')
  if (result.epochBlock <= changed.block) fail('no epoch ran after the change')
  if (!process.exitCode) writeFileSync('evidence/jump.json', `${JSON.stringify(result, null, 2)}\n`)
} finally {
  child.kill('SIGINT')
}
