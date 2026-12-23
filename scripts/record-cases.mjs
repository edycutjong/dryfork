// Run a test case against the archive node and keep the node's answers, so that the test can run with the network off.
// usage: node scripts/record-cases.mjs real-change|opening|two-blocks|local-build
import { readFileSync, writeFileSync } from 'node:fs'
import { Guard, openSnapshot, Snapshot, sealSnapshot } from '../core/src/index.ts'
import * as cases from '../core/test/recorded/cases.ts'
import { learned } from '../core/test/recorded/extra.ts'
import { EPOCH, localBuild } from '../core/test/recorded/local-build.ts'

const [name] = process.argv.slice(2)
const known = {
  'real-change': { run: cases.realChange, netuid: 3, block: 9_766_904 },
  opening: { run: cases.opening, netuid: 28, block: 9_772_279 },
  // stands on the bundled snapshot: only what that one lacks is kept
  'local-build': { run: localBuild, netuid: 114, block: EPOCH },
  'two-blocks': { run: cases.twoBlocks, netuid: 114, block: cases.AFTER, base: '../snapshots/114/' },
}[name]
if (!known) throw new Error('say which: real-change, opening, two-blocks or local-build')
const node = new Guard({ onWait: (s, why) => console.error(`waiting ${s} s: ${why}`) })
let recorder = new Snapshot({ node })
if (known.base) {
  const at = (file) => readFileSync(new URL(known.base + file, import.meta.url))
  const base = await openSnapshot(JSON.parse(at('manifest.json')), at('state.bin.gz'))
  const both = base.over(node, false)
  recorder = await learned(both, recorder, () => known.run(new Guard({ upstream: both })))
} else await known.run(new Guard({ upstream: recorder }))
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
