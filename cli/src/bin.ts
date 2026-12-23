#!/usr/bin/env node
process.env.LOG_LEVEL ??= 'error'
const { exitCode, main } = await import('./main.ts')

let code: number
try {
  code = await main(process.argv.slice(2))
} catch (e) {
  code = exitCode(e)
  console.error(`dryfork: ${(e as Error).message}`)
  if (code === 2) console.error('Run "dryfork --help" for usage.')
  if (code === 4 && process.env.DEBUG) console.error((e as Error).stack)
}
// The engine keeps the process alive. Leave only when everything printed has reached the pipe.
process.stdout.write('', () => process.stderr.write('', () => process.exit(code)))
