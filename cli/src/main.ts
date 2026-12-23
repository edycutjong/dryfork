import { existsSync, readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import type { Report } from '@dryfork/core'
import {
  ARCHIVE,
  ChainRefused,
  describeProof,
  describeReport,
  Guard,
  Integrity,
  NoBlock,
  NodeUnavailable,
  NoEpoch,
  NothingToMeasure,
  OfflineRead,
  overLimit,
  parseChange,
  proveEpoch,
  RefusedUpstream,
  SETTINGS,
  SPLIT_PARTS,
  Unsafe,
  Usage,
  whatIf,
} from '@dryfork/core'
import { DiskCache } from '@dryfork/core/cache'

const HELP = `dryfork: fork Bittensor with a subnet's real state, change one thing, run the epoch, and read who gains and who loses.

Usage
  dryfork what-if --netuid <n> <change>    run the subnet's last epoch with and without one change
  dryfork prove --netuid <n> --block <e>   run a past epoch on a fork and compare it with mainnet, byte for byte

Changes (one at a time)
  --set <name>=<value>       a setting that acts in the epoch: ${SETTINGS.map((s) => s.name).join(', ')}
  --split <part>=<percent>   ${SPLIT_PARTS.join(', ')}; exactly one part is "rest": --split miner=33,validator=rest
  --silence <slot>           a validator stops setting weights
  --stake <slot>=<+/-TAO>    stake added to or taken from a slot: --stake 12=+100
  --weights <file>           weights of one or more validators, as JSON

Options
  --block <e>           block of a past epoch (what-if: default is the newest finished one)
  --fail-if-loss <p>%   exit 7 when a slot loses more than this
  --json                print the result as JSON
  --endpoint <url>      archive node to read from (default ${ARCHIVE})
  --no-cache            read everything from the chain again
  -h, --help            show this text
  -v, --version         show the version

dryfork only reads from the real chain. It never signs or sends anything to it.

Exit codes: 0 done, or equal · 1 unexpected error · 2 wrong arguments · 3 node unavailable · 4 differs from mainnet
            5 refused for safety · 6 wrong checksum, a read the snapshot lacks, or a runtime we cannot read
            7 a loss above --fail-if-loss · 8 nothing to measure · 9 the chain refused the change
`
/** package.json sits two levels above the source and one above the bundle */
const PACKAGE = ['../package.json', '../../package.json']
  .map((p) => new URL(p, import.meta.url))
  .filter((u) => existsSync(u) && JSON.parse(readFileSync(u, 'utf8')).name === 'dryfork')[0]!

const wholeNumber = (name: string, text: string | undefined): number => {
  if (!text || !/^\d+$/.test(text)) throw new Usage(`--${name} needs a whole number`)
  return Number(text)
}

export const exitCode = (e: unknown): number => {
  if (e instanceof Usage || e instanceof NoEpoch || e instanceof NoBlock) return 2
  if ((e as { code?: string })?.code?.startsWith('ERR_PARSE_ARGS')) return 2
  if (e instanceof NodeUnavailable) return 3
  if (e instanceof RefusedUpstream || e instanceof Unsafe) return 5
  if (e instanceof OfflineRead || e instanceof Integrity) return 6
  if (e instanceof NothingToMeasure) return 8
  if (e instanceof ChainRefused) return 9
  return 1
}

const CHANGES = ['set', 'split', 'silence', 'stake', 'weights'] as const

/** the one change on the command line, as the text the core's own parser takes */
const changeText = (values: Record<string, unknown>): string => {
  const given = CHANGES.filter((k) => values[k] !== undefined)
  if (given.length !== 1 || (values[given[0]!] as string[]).length !== 1)
    throw new Usage(`what-if needs exactly one change: ${CHANGES.map((c) => `--${c}`).join(', ')}`)
  const kind = given[0]!
  const [text] = values[kind] as string[]
  if (kind !== 'weights') return `--${kind} ${text}`
  if (!existsSync(text!)) throw new Usage(`--weights: there is no file ${text}`)
  return `--weights ${readFileSync(text!, 'utf8')}`
}

const lossLimit = (text: string | undefined): number | undefined => {
  if (text === undefined) return undefined
  const m = /^(\d+(?:\.\d+)?)%?$/.exec(text)
  if (!m || Number(m[1]) > 100)
    throw new Usage(`--fail-if-loss needs a percent, for example 10%, not "${text}"`)
  return Number(m[1])
}

/** a mismatch with mainnet outranks everything the report says */
export const reportCode = (r: Report, limit?: number): number => {
  if (r.control.misses.length) return 4
  return limit !== undefined && overLimit(r, limit).length ? 7 : 0
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      netuid: { type: 'string' },
      block: { type: 'string' },
      ...(Object.fromEntries(CHANGES.map((c) => [c, { type: 'string', multiple: true }])) as Record<
        (typeof CHANGES)[number],
        { type: 'string'; multiple: true }
      >),
      'fail-if-loss': { type: 'string' },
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
  const [command] = positionals
  if (positionals.length > 1 || !['prove', 'what-if'].includes(command!))
    throw new Usage(`unknown command: ${positionals.join(' ')}`)
  const netuid = wholeNumber('netuid', values.netuid)
  const limit = lossLimit(values['fail-if-loss'])
  // read before anything is fetched: a typing mistake should not cost a minute
  const change = command === 'what-if' ? parseChange(changeText(values)) : undefined
  const block =
    command === 'prove' || values.block !== undefined ? wholeNumber('block', values.block) : undefined
  const guard = new Guard({
    ...(values.endpoint && { endpoint: values.endpoint }),
    onWait: (s, why) => console.error(`  waiting ${s} s: ${why}`),
  })
  const shared = {
    netuid,
    guard,
    ...(!values['no-cache'] && { cache: new DiskCache() }),
    onStep: (text: string) => console.error(`  ${text}`),
  }
  try {
    if (change) {
      const report = await whatIf({ ...shared, change, ...(block !== undefined && { block }) })
      console.log(values.json ? JSON.stringify(report, null, 2) : describeReport(report))
      return reportCode(report, limit)
    }
    const proof = await proveEpoch({ ...shared, block: block! })
    console.log(values.json ? JSON.stringify(proof, null, 2) : describeProof(proof))
    return proof.verdict === 'different' ? 4 : 0
  } finally {
    await guard.close()
  }
}
