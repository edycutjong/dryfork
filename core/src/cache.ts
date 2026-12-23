import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { Cache } from './engine.ts'
import type { StoreData } from './store.ts'

const CODE = '0x3a636f6465'
const VERSION = 1
interface Saved extends StoreData {
  version: number
  code?: string
}

/** What was read at a block stays true for ever, so it is kept: one file per block, the runtime once per version. */
export class DiskCache implements Cache {
  readonly root: string
  constructor(root = process.env.DRYFORK_CACHE ?? join(homedir(), '.cache', 'dryfork', 'v1')) {
    this.root = root
  }

  async load(store: { hash: string; fromData(d: StoreData): unknown; kv: Map<string, string | null> }) {
    try {
      const saved: Saved = JSON.parse(gunzipSync(await readFile(this.#state(store.hash))).toString())
      if (saved.version !== VERSION) return false
      const code = saved.code && (await readFile(this.#runtime(saved.code)))
      if (code && createHash('sha256').update(code).digest('hex') !== saved.code) return false
      store.fromData(saved)
      if (code) store.kv.set(CODE, `0x${code.toString('hex')}`)
      return true
    } catch {
      return false // absent or damaged: read it from the chain again
    }
  }

  async save(store: { hash: string; toData(): StoreData }) {
    const data = store.toData()
    const saved: Saved = { version: VERSION, ...data, kv: data.kv.filter(([k]) => k !== CODE) }
    const code = data.kv.find(([k]) => k === CODE)?.[1]
    if (code) {
      const bytes = Buffer.from(code.slice(2), 'hex')
      saved.code = createHash('sha256').update(bytes).digest('hex')
      await this.#write(this.#runtime(saved.code), bytes)
    }
    await this.#write(this.#state(store.hash), gzipSync(JSON.stringify(saved)))
  }

  /** released runtimes share the folder with the ones read from the chain: same bytes, same name */
  readonly codes = {
    load: async (sha: string): Promise<Uint8Array | null> => {
      try {
        const code = await readFile(this.#runtime(sha))
        return createHash('sha256').update(code).digest('hex') === sha ? code : null
      } catch {
        return null
      }
    },
    save: (sha: string, code: Uint8Array) => this.#write(this.#runtime(sha), code),
  }

  #state(hash: string) {
    return join(this.root, 'state', `${hash}.json.gz`)
  }
  #runtime(sha: string) {
    return join(this.root, 'runtime', `${sha}.wasm`)
  }
  async #write(file: string, data: Uint8Array) {
    await mkdir(join(file, '..'), { recursive: true })
    const partial = `${file}.${process.pid}.tmp`
    await writeFile(partial, data)
    await rename(partial, file)
  }
}
