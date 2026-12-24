// What the built page sends before anything is computed, gzipped: the script and style of the first screen, and the
// document itself, which carries its pictures as drawings (web/pictures.ts), so that they stand before any script runs.
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const dist = new URL('../web/dist/', import.meta.url)
const BUDGET = { code: 32_000, all: 96_000 }
const html = readFileSync(new URL('index.html', dist), 'utf8')
const files = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1])
if (!files.length) throw new Error('no script or style found in index.html')
const size = (data) => gzipSync(data).length
const code = files.reduce((sum, f) => sum + size(readFileSync(new URL(f, dist))), 0)
const all = code + size(html)
console.log(`script and style: ${code} bytes gzipped, budget ${BUDGET.code} (${files.join(', ')})`)
console.log(`with the document and its drawings: ${all}, budget ${BUDGET.all}`)
if (code > BUDGET.code || all > BUDGET.all) process.exit(1)
