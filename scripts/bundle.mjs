// Our TypeScript becomes two files, the command and the library; the packages they use stay ordinary dependencies.
import { build } from 'esbuild'

for (const [entry, outfile] of [
  ['cli/src/bin.ts', 'dist/dryfork.js'],
  ['core/src/index.ts', 'dist/core.js'],
])
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['@acala-network/*', '@polkadot/*', 'ws'],
  })
