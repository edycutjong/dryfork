import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Integrity, Usage } from '../src/errors.ts'
import type { CodeCache } from '../src/releases.ts'
import { fetchRelease, releasesBetween, sha256 } from '../src/releases.ts'

const code = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])
const site = (manifest: object, wasm: Uint8Array) => {
  const asked: string[] = []
  const fetcher = async (url: string) => {
    asked.push(url.split('/').at(-1)!)
    return url.endsWith('.json') ? Response.json(manifest) : new Response(wasm.slice())
  }
  return { asked, fetcher }
}
const manifest = async (spec = 601) => ({
  wasm_sha256: await sha256(code),
  spec_version: spec,
  proposal: { blockHeight: 7 },
})

describe('a released runtime', () => {
  it('runs only when its checksum is the one in its own manifest', async () => {
    const good = site(await manifest(), code)
    expect(await fetchRelease(601, good)).toMatchObject({
      spec: 601,
      proposed: 7,
      code: '0x0061736d01000000',
    })
    const changed = code.slice()
    changed[7] = 1
    const kept: string[] = []
    const cache: CodeCache = { load: async () => null, save: async (hash) => void kept.push(hash) }
    await expect(fetchRelease(601, { ...site(await manifest(), changed), cache })).rejects.toThrow(Integrity)
    expect(kept).toEqual([])
  })

  it('is refused when the manifest belongs to another release, or names no runtime', async () => {
    await expect(fetchRelease(601, site(await manifest(600), code))).rejects.toThrow(Integrity)
    await expect(fetchRelease(601, site({ spec_version: 601 }, code))).rejects.toThrow(Integrity)
  })

  it('may carry a deployment record in place of the manifest, as v502 does', async () => {
    const digest = async (wasm: Uint8Array) => ({ sha256: `0x${await sha256(wasm)}` })
    const hotfix = (files: Record<string, object>, wasm = code) => ({
      fetcher: async (url: string) => {
        const name = url.split('/').at(-1)!
        if (name === 'subtensor.wasm') return new Response(wasm.slice())
        return files[name] ? Response.json(files[name]) : new Response('', { status: 404 })
      },
    })
    const files = {
      'deployment.json': { spec_version: 502, first_mainnet_block: 9695241 },
      'subtensor-digest.json': await digest(code),
    }
    expect(await fetchRelease(502, hotfix(files))).toMatchObject({ spec: 502, proposed: 9695236 })
    await expect(fetchRelease(502, hotfix(files, new Uint8Array([1])))).rejects.toThrow(Integrity)
    await expect(fetchRelease(507, hotfix(files))).rejects.toThrow(Integrity)
    await expect(fetchRelease(999, hotfix({}))).rejects.toThrow(/there is no release v999/)
  })

  it('is not downloaded twice', async () => {
    const { asked, fetcher } = site(await manifest(), code)
    await fetchRelease(601, { fetcher, cache: { load: async () => code, save: async () => {} } })
    expect(asked).toEqual(['upgrade-manifest.json'])
  })

  it('compares neighbours: every release between the two is named', async () => {
    const list = ['v602', 'v601', 'v600', 'nightly', 'v509', 'v508'].map((tag_name) => ({ tag_name }))
    const fetcher = async () => Response.json(list)
    expect(await releasesBetween(509, 602, fetcher)).toEqual([509, 600, 601, 602])
    await expect(releasesBetween(510, 602, fetcher)).rejects.toThrow(Usage)
    await expect(releasesBetween(602, 509, fetcher)).rejects.toThrow(/older/)
  })

  it('is the binary mainnet ran: one hash in the proof and in the comparison', () => {
    const json = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))
    const released = new Map<number, string>()
    for (const { runtime, upgradedTo } of json('evidence/upgrade-pairs.json'))
      for (const r of [runtime, upgradedTo]) {
        expect(released.get(r.spec) ?? r.sha256).toBe(r.sha256)
        released.set(r.spec, r.sha256)
      }
    for (const b of json('evidence/upgrade-block.json')) expect(b.sha256).toBe(released.get(b.spec))
  })
})
