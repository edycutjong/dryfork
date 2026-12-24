// What the built page sends before anything is computed: the script and style of the first screen, gzipped.
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const dist = new URL('../web/dist/', import.meta.url)
const BUDGET = 60_000
const html = readFileSync(new URL('index.html', dist), 'utf8')
const files = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1])
if (!files.length) throw new Error('no script or style found in index.html')
let total = gzipSync(html).length
for (const f of files) total += gzipSync(readFileSync(new URL(f, dist))).length
console.log(`first screen: ${total} bytes gzipped (${['index.html', ...files].join(', ')}), budget ${BUDGET}`)
if (total > BUDGET) process.exit(1)
