#!/usr/bin/env node
process.env.LOG_LEVEL ??= 'error'
const { exitCode, main } = await import('./main.ts')
try {
  process.exit(await main(process.argv.slice(2)))
} catch (e) {
  const code = exitCode(e)
  console.error(`dryfork: ${(e as Error).message}`)
  if (code === 2) console.error('Run "dryfork --help" for usage.')
  if (code === 4 && process.env.DEBUG) console.error((e as Error).stack)
  process.exit(code)
}
