import { existsSync, readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import {
  ARCHIVE,
  describeProof,
  Guard,
  NoBlock,
  NodeUnavailable,
  NoEpoch,
  OfflineRead,
  proveEpoch,
  RefusedUpstream,
} from '@dryfork/core'
import { DiskCache } from '@dryfork/core/cache'

const HELP = `dryfork: fork Bittensor with a subnet's real state and run its next epoch.

Usage
  dryfork prove --netuid <n> --block <e>   run a past epoch on a fork and compare it with mainnet, byte for byte

Options
  --json              print the result as JSON
  --endpoint <url>    archive node to read from (default ${ARCHIVE})
  --no-cache          read everything from the chain again
  -h, --help          show this text
  -v, --version       show the version

dryfork only reads from the real chain. It never signs or sends anything to it.

Exit codes: 0 equal · 1 different · 2 wrong arguments · 3 node unavailable · 4 internal error
            5 refused to send something to the real chain · 6 a read was needed while offline
`
/** package.json sits two levels above the source and one above the bundle */
const PACKAGE = ['../package.json', '../../package.json']
  .map((p) => new URL(p, import.meta.url))
  .filter((u) => existsSync(u) && JSON.parse(readFileSync(u, 'utf8')).name === 'dryfork')[0]!

class Usage extends Error {}

const wholeNumber = (name: string, text: string | undefined): number => {
  if (!text || !/^\d+$/.test(text)) throw new Usage(`--${name} needs a whole number`)
  return Number(text)
}

export const exitCode = (e: unknown): number => {
  if (e instanceof Usage || e instanceof NoEpoch || e instanceof NoBlock) return 2
  if ((e as { code?: string })?.code?.startsWith('ERR_PARSE_ARGS')) return 2
  if (e instanceof NodeUnavailable) return 3
  if (e instanceof RefusedUpstream) return 5
  if (e instanceof OfflineRead) return 6
  return 4
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      netuid: { type: 'string' },
      block: { type: 'string' },
      endpoint: { type: 'string' },
      json: { type: 'boolean' },
      'no-cache': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })
  if (values.version) {
    console.log(JSON.parse(readFileSync(PACKAGE, 'utf8')).version)
    return 0
  }
  if (values.help || !positionals.length) {
    console.log(HELP)
    return values.help ? 0 : 2
  }
  if (positionals.length > 1 || positionals[0] !== 'prove')
    throw new Usage(`unknown command: ${positionals.join(' ')}`)
  const guard = new Guard({
    ...(values.endpoint && { endpoint: values.endpoint }),
    onWait: (s, why) => console.error(`  waiting ${s} s: ${why}`),
  })
  try {
    const proof = await proveEpoch({
      netuid: wholeNumber('netuid', values.netuid),
      block: wholeNumber('block', values.block),
      guard,
      ...(!values['no-cache'] && { cache: new DiskCache() }),
      onStep: (text) => console.error(`  ${text}`),
    })
    console.log(values.json ? JSON.stringify(proof, null, 2) : describeProof(proof))
    return proof.verdict === 'different' ? 1 : 0
  } finally {
    await guard.close()
  }
}
