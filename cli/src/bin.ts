#!/usr/bin/env node
import { leave } from './leave.ts'

process.env.LOG_LEVEL ??= 'error'
const { exitCode, main } = await import('./main.ts')

/** what to do after each kind of failure; the message above says what happened and why */
const run = 'npx github:edycutjong/dryfork'
const NEXT: Record<number, string> = {
  1: 'run it again with DEBUG=1 and keep what it prints.',
  2: `${run} --help`,
  3: `try again in a few minutes. "${run} doctor" shows whether the public node is throttling you, and what-if --offline answers from a snapshot.`,
  5: 'use the test wallet "alice" and the address this fork printed; no real key belongs here.',
  6: `run it without --offline, or make the snapshot again: ${run} snapshot build --netuid <n>`,
  8: `choose a change that acts in an epoch, for example: ${run} what-if --netuid <n> --split miner=33,validator=rest`,
  9: 'nothing was sent anywhere. Change what the chain named above and run it again.',
}

let code: number
try {
  code = await main(process.argv.slice(2))
} catch (e) {
  code = exitCode(e)
  console.error(`dryfork: ${(e as Error).message}`)
  if (NEXT[code]) console.error(`Next: ${NEXT[code]}`)
  if (process.env.DEBUG) console.error((e as Error).stack)
}
leave(code)
