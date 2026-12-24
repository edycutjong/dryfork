import { u8aToHex } from '@polkadot/util'
import { Integrity, Usage } from './errors.ts'
import type { Guard } from './guard.ts'
import { NodeUnavailable } from './guard.ts'
import type { Hex } from './store.ts'

/** where the core team publishes each runtime with the hash that was voted on */
const RELEASES = 'https://github.com/RaoFoundation/subtensor/releases'
const API = 'https://api.github.com/repos/RaoFoundation/subtensor/releases'

export interface Release {
  spec: number
  sha256: string
  /** the block in which the upgrade was proposed */
  proposed: number
  code: Hex
}
type Fetch = (url: string) => Promise<Response>

/** keeps downloaded runtimes, by hash; the core works without one */
export interface CodeCache {
  load(sha256: string): Promise<Uint8Array | null>
  save(sha256: string, code: Uint8Array): Promise<void>
}

export const sha256 = async (data: Uint8Array): Promise<string> => {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** "v601" or "601" */
export const parseVersion = (text: string): number => {
  const m = /^v?(\d{1,6})$/.exec(text)
  if (!m) throw new Usage(`"${text}" is not a release: they are named v601, for example`)
  return Number(m[1])
}

async function get(url: string, what: string, fetcher: Fetch): Promise<Response> {
  const r = await fetcher(url)
  if (r.status === 404) throw new Usage(`there is no release ${what}: see ${RELEASES}`)
  if (!r.ok) throw new NodeUnavailable(`GitHub answered ${r.status} for ${what}`)
  return r
}

/** Versions between two releases, both included, oldest first. */
export async function releasesBetween(from: number, to: number, fetcher: Fetch = fetch): Promise<number[]> {
  const found = new Set<number>()
  for (let page = 1; page <= 10; page++) {
    const list = (await (await get(`${API}?per_page=100&page=${page}`, 'list', fetcher)).json()) as {
      tag_name: string
    }[]
    for (const { tag_name } of list) if (/^v\d+$/.test(tag_name)) found.add(Number(tag_name.slice(1)))
    if (list.length < 100 || Math.min(...found) <= from) break
  }
  for (const v of [from, to]) if (!found.has(v)) throw new Usage(`there is no release v${v}: see ${RELEASES}`)
  if (from >= to) throw new Usage(`--from must be older than --to: v${from} is not older than v${to}`)
  return [...found].filter((v) => v >= from && v <= to).sort((a, b) => a - b)
}

interface Named {
  spec: unknown
  sha256: string
  proposed: number
}
/**
 * What a release says about itself. Most carry the manifest of the vote. One published after it had gone live (v502, for
 * example) carries a deployment record and the build's digest instead: the version, the block and the same kind of hash.
 */
async function manifestOf(at: string, name: string, fetcher: Fetch): Promise<Named> {
  const r = await fetcher(`${at}/upgrade-manifest.json`)
  if (r.status !== 404) {
    if (!r.ok) throw new NodeUnavailable(`GitHub answered ${r.status} for ${name}`)
    const m: any = await r.json()
    return {
      spec: m.spec_version,
      sha256: String(m.wasm_sha256 ?? ''),
      proposed: Number(m.proposal?.blockHeight ?? 0),
    }
  }
  const [live, digest]: any[] = await Promise.all(
    ['deployment.json', 'subtensor-digest.json'].map(async (f) =>
      (await get(`${at}/${f}`, name, fetcher)).json(),
    ),
  )
  return {
    spec: live.spec_version,
    sha256: String(digest.sha256 ?? ''),
    // a few blocks earlier, so that the search for the first block starts under the version before
    proposed: Math.max(0, Number(live.first_mainnet_block ?? 0) - 5),
  }
}

/** A released runtime. Its hash must be the one the release itself names, or it does not run. */
export async function fetchRelease(
  spec: number,
  { cache, fetcher = fetch }: { cache?: CodeCache; fetcher?: Fetch } = {},
): Promise<Release> {
  const name = `v${spec}`
  const at = `${RELEASES}/download/${name}`
  const named = await manifestOf(at, name, fetcher)
  const expected = named.sha256.replace(/^0x/, '')
  if (!/^[0-9a-f]{64}$/.test(expected) || named.spec !== spec)
    throw new Integrity(`the manifest of release ${name} does not name its runtime`)
  let code = await cache?.load(expected)
  if (!code) {
    code = new Uint8Array(await (await get(`${at}/subtensor.wasm`, name, fetcher)).arrayBuffer())
    const actual = await sha256(code)
    if (actual !== expected)
      throw new Integrity(
        `release ${name} has another checksum than its manifest: ${actual}, not ${expected}`,
      )
    await cache?.save(expected, code)
  }
  return {
    spec,
    sha256: expected,
    proposed: named.proposed,
    code: u8aToHex(code),
  }
}

/** the runtime version the chain will use for the block after this one */
export async function versionAt(guard: Guard, block: number): Promise<number> {
  const hash = await guard.send('chain_getBlockHash', [block])
  return (await guard.send('state_getRuntimeVersion', [hash])).specVersion
}

/** First block whose state holds this version or a newer one; null when the chain is not there yet. */
export async function liveSince(
  guard: Guard,
  { spec, proposed }: Pick<Release, 'spec' | 'proposed'>,
  head: number,
): Promise<number | null> {
  let low = proposed
  let step = 128
  let high = Math.min(head, low + step)
  while ((await versionAt(guard, high)) < spec) {
    if (high >= head) return null
    low = high
    step *= 2
    high = Math.min(head, high + step)
  }
  while (high - low > 1) {
    const mid = (low + high) >> 1
    if ((await versionAt(guard, mid)) >= spec) high = mid
    else low = mid
  }
  return high
}
