import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url))

/** the count on the first screen comes from the proof file itself, at every build; the newest line of a row stands */
const lines = readFileSync(page('../evidence/proof.jsonl'), 'utf8').split('\n').filter(Boolean)
const rows = [...new Map(lines.map((l) => JSON.parse(l)).map((r) => [String(r.row), r])).values()]
const epochs = rows.filter((r) => r.set !== 'C')
const equal = epochs.filter((r) => String(r.verdict).startsWith('equal'))

export default defineConfig({
  base: '/',
  plugins: [
    {
      name: 'counts',
      transformIndexHtml: (html) =>
        html.replace('%EPOCHS_EQUAL%', String(equal.length)).replace('%EPOCHS_RUN%', String(epochs.length)),
    },
  ],
  build: {
    target: 'esnext',
    rollupOptions: { input: { main: page('index.html'), proof: page('proof/index.html') } },
  },
  worker: { format: 'es' },
})
