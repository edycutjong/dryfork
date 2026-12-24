// Every change the page offers, run again from the files the page is built with, network off: each must give the answer
// the page shows before anybody presses "Run".  usage: node scripts/verify-offline.mjs [folder] [netuid ...]
import { readdirSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { u8aToHex } from '@polkadot/util'
import { Guard, openSnapshot, parseChange, whatIf } from '../core/src/index.ts'

const [folder = 'web/public/data', ...only] = process.argv.slice(2)
const CODE = '0x3a636f6465'
const netuids = only.length ? only : readdirSync(folder).filter((n) => /^\d+$/.test(n))
const same = (r, error) => JSON.stringify(r ? { ...r, timing: undefined } : error)
let bad = 0
for (const netuid of netuids) {
  const json = (name) => JSON.parse(readFileSync(`${folder}/${netuid}/${name}`, 'utf8'))
  const manifest = json('manifest.json')
  const snapshot = await openSnapshot(manifest, readFileSync(`${folder}/${netuid}/state.bin.gz`))
  snapshot.partial = true
  const code = u8aToHex(gunzipSync(readFileSync(`${folder}/runtime-${manifest.spec}.wasm.gz`)))
  // as the page does: the epoch's runtime goes back where no runtime is held
  for (const [hash, state] of snapshot.states)
    if (hash !== manifest.blockHash && !state.kv.has(CODE)) state.kv.set(CODE, code)
  const { runs } = json('reports.json')
  for (const { text, report, error } of runs) {
    const started = Date.now()
    let got
    try {
      got = same(
        await whatIf({
          netuid: Number(netuid),
          block: manifest.block,
          change: parseChange(text),
          guard: new Guard({ upstream: snapshot }),
        }),
      )
    } catch (e) {
      got = same(undefined, { name: e.name, message: e.message })
    }
    const want = same(report, error)
    const ok = got === want
    if (!ok) {
      bad++
      // where the two answers part, so that a red run says why
      let i = 0
      while (got[i] === want[i]) i++
      console.log(
        `  here ${got.slice(Math.max(0, i - 80), i + 160)}\n  page ${want.slice(Math.max(0, i - 80), i + 160)}`,
      )
    }
    console.log(
      `${ok ? 'ok    ' : 'FAILED'} subnet ${netuid} ${text} (${((Date.now() - started) / 1000).toFixed(1)} s)`,
    )
  }
}
console.log(
  bad
    ? `${bad} answers differ from the page's`
    : 'every offered change gives the page’s own answer, network off',
)
process.exit(bad ? 1 : 0)
