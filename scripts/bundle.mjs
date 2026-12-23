// Our TypeScript becomes one file; the packages it uses stay ordinary dependencies.
import { build } from 'esbuild'

await build({
  entryPoints: ['cli/src/bin.ts'],
  outfile: 'dist/dryfork.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['@acala-network/*', '@polkadot/*', 'ws'],
})
