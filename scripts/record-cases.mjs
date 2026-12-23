// Run a test case against the archive node and keep the node's answers, so that the test can run with the network off.
// usage: node scripts/record-cases.mjs real-change|opening
import { writeFileSync } from 'node:fs'
import { Guard, Snapshot, sealSnapshot } from '../core/src/index.ts'
import * as cases from '../core/test/recorded/cases.ts'

const [name] = process.argv.slice(2)
const known = {
  'real-change': { run: cases.realChange, netuid: 3, block: 9_766_904 },
  opening: { run: cases.opening, netuid: 28, block: 9_772_279 },
}[name]
if (!known) throw new Error('say which: real-change or opening')
const node = new Guard({ onWait: (s, why) => console.error(`waiting ${s} s: ${why}`) })
const recorder = new Snapshot({ node })
await known.run(new Guard({ upstream: recorder }))
const { netuid, block } = known
const blockHash = await recorder.send('chain_getBlockHash', [block])
const { specVersion: spec } = await recorder.send('state_getRuntimeVersion', [blockHash])
const { manifest, file } = await sealSnapshot(recorder, {
  netuid,
  subnetName: '',
  block,
  blockHash,
  spec,
  head: block,
  runs: [{ text: name, result: 'core/test/recorded.test.ts' }],
})
const at = (end) => new URL(`../core/test/recorded/${name}.${end}`, import.meta.url)
writeFileSync(at('bin.gz'), file)
writeFileSync(at('json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`${name}: ${manifest.keys} keys, ${file.length} bytes`)
process.exit(0)
