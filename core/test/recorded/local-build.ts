// `dryfork upgrade --wasm`: the released v601 file applied as a build of one's own, and as release v601, to the
// same epoch of subnet 114 (the one the v600 -> v601 pair uses). Recorded once by scripts/record-cases.mjs.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { hexToU8a } from '@polkadot/util'
import type { Guard } from '../../src/guard.ts'
import type { CodeCache } from '../../src/releases.ts'
import type { Report } from '../../src/report-types.ts'
import { upgrade } from '../../src/upgrade.ts'

export const EPOCH = 9_773_633
const releases = JSON.parse(readFileSync(new URL('releases-600-601.json', import.meta.url), 'utf8'))
/** the released v601 binary as the repository already carries it for the page */
const v601 = new Uint8Array(
  gunzipSync(readFileSync(new URL('../../../web/public/data/runtime-601.wasm.gz', import.meta.url))),
)

/** GitHub's three answers, without GitHub */
const fetcher = async (url: string) => {
  if (url.includes('api.github.com')) return Response.json([{ tag_name: 'v601' }, { tag_name: 'v600' }])
  const spec = /\/v(\d+)\/upgrade-manifest\.json$/.exec(url)?.[1]
  return spec ? Response.json(releases[spec]) : new Response('not here', { status: 404 })
}

export async function localBuild(guard: Guard) {
  // v600 is the runtime the block itself has: it is read from the chain's state, and checked against its manifest
  const codes: CodeCache = {
    load: async (sha) => {
      if (sha === releases[601].wasm_sha256.replace(/^0x/, '')) return v601
      const hash = await guard.send('chain_getBlockHash', [EPOCH - 1])
      return hexToU8a(await guard.send('state_getStorage', ['0x3a636f6465', hash]))
    },
    save: async () => {},
  }
  const [release] = (await upgrade({ netuid: 114, from: 600, to: 601, guard, codes, fetcher })) as Report[]
  const [local] = (await upgrade({
    netuid: 114,
    wasm: { code: v601, name: 'subtensor.wasm' },
    block: EPOCH,
    guard,
  })) as Report[]
  return { release: release!, local: local!, manifest: releases[601].wasm_sha256.replace(/^0x/, '') }
}
