import { existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { Edit, PassedOver, Report } from '@dryfork/core'
import {
  ARCHIVE,
  ChainRefused,
  describeProof,
  describeReplay,
  describeReport,
  Guard,
  Integrity,
  isPassedOver,
  lastEpoch,
  NoBlock,
  NodeUnavailable,
  NoEpoch,
  NothingToMeasure,
  OfflineRead,
  overLimit,
  parseChange,
  parseVersion,
  proveEpoch,
  RefusedUpstream,
  replayBlock,
  SETTINGS,
  SPLIT_PARTS,
  Unsafe,
  Usage,
  upgrade,
  verifySnapshot,
  whatIf,
  whatIfTempo,
} from '@dryfork/core'
import { DiskCache } from '@dryfork/core/cache'
import { DEV_WALLET, writeDevWallet } from './dev-wallet.ts'
import { describeChecks, diagnose, doctorCode } from './doctor.ts'
import { writeHtml } from './html.ts'
import type { AsResult, JumpStart } from './local-node.ts'
import { startNode } from './local-node.ts'
import type { ProofLine } from './proof-list.ts'
import { append, describeLine, finished, isEqual, pickRows, proofList, runRow } from './proof-list.ts'
import type { Running } from './run.ts'
import { announce, control, findRunning, runGuarded } from './run.ts'
import {
  buildSnapshot,
  describeSnapshot,
  pulledTo,
  pullSnapshot,
  readSnapshot,
  SERVED_SUBNETS,
  servedAt,
} from './snapshots.ts'

const HELP = `dryfork: fork Bittensor with a subnet's real state, change one thing, run the epoch, and read who gains and who loses.

Usage
  dryfork what-if --netuid <n> <change>    run the subnet's last epoch with and without one change
  dryfork upgrade --netuid <n> --from <v> --to <v>
                                           run the last epoch before the newer release under both
  dryfork upgrade --netuid <n> --wasm <file> [--no-migrations]
                                           the same against a runtime you built yourself
  dryfork prove --netuid <n> --block <e>   run a past epoch on a fork and compare it with mainnet, byte for byte
  dryfork prove --row <id>                 repeat one row of the published proof list (C1 to C18, M1 to M6, 1 to 117)
  dryfork prove --set <C|M|R|H|J>          repeat a whole group of it
  dryfork replay <block>                   build a past block again with its own transactions and compare all it wrote

  dryfork up --netuid <n>                  start a local node on a fork, for btcli and the SDK
  dryfork run -- <command>                 run btcli, a script or any program on it; it can reach this fork only
  dryfork as <who> -- <pallet.call> <args> one call on it as any key: owner, uid:12, coldkey:12 or an address
  dryfork delegate <owner|validator|uid:n> let the public test wallet act for the owner, or set a validator's weights
  dryfork jump                             build blocks on the local node until the subnet's next epoch has run
  dryfork doctor                           check the Node version, free disk and what the public node says

  dryfork snapshot build --netuid <n>      keep everything an epoch reads in one file, and check it with the network off
  dryfork snapshot verify --netuid <n>     read part of a snapshot again from a public node
  dryfork snapshot pull --netuid <n>       fetch the page's state of one of ${SERVED_SUBNETS.length} subnets (or --from <url>), for --offline

Changes (one at a time)
  --set <name>=<value>       a setting that acts in the epoch: ${SETTINGS.map((s) => s.name).join(', ')}
  --split <part>=<percent>   ${SPLIT_PARTS.join(', ')}; exactly one part is "rest": --split miner=33,validator=rest
  --silence <slot>           a validator stops setting weights
  --stake <slot>=<+/-TAO>    stake added to or taken from a slot: --stake 12=+100
  --weights <file>           weights of one or more validators, as JSON

Options
  --block <e>           block of a past epoch (what-if: default is the newest finished one)
  --mode tempo          what-if: build new blocks after that epoch and run the next one, instead of that epoch again
  --blocks <k>          with --mode tempo: how many (default 36, about 20 s each the first time; a whole tempo at most)
  --fail-if-loss <p>%   exit 7 when a slot loses more than this
  --json                what-if, upgrade, prove, as, delegate, jump, doctor: print the result as JSON
  --html <file>         what-if, upgrade: also write the report as one HTML file that needs no network
  --out <file>          prove --row, --set: add each row to this file, and pass over rows that have a result in it
  --offline             what-if, prove, up: use the snapshot that came with dryfork, and no network
                        (up then forks just before its epoch and holds what the first 4 blocks read)
  --snapshot <folder>   the same with another snapshot; without --offline, what it lacks is read from the node
  --local-node          snapshot build: also keep what a local node reads in its first blocks
  --at <block>          up: fork after this block, latest, or last-epoch (the epoch is then the first new block)
  --port <n>            up, run, as, delegate: port of the local node (up: any free one)
  --no-fence            run: hold only Python to the fork, for a program that also needs another address
  --allow-origin <url>  up: let web pages of this address connect
  --wallet-home <dir>   up: also write the public test wallet "alice" under this folder, for a script of yours
  --endpoint <url>      archive node to read from (default ${ARCHIVE})
  --no-cache            read everything from the chain again
  -h, --help            show this text
  -v, --version         show the version

dryfork only reads from the real chain. It never signs or sends anything to it.

Exit codes: 0 done, or equal · 1 unexpected error · 2 wrong arguments · 3 node unavailable · 4 differs from mainnet
            5 refused for safety · 6 wrong checksum, a read the snapshot lacks, or a runtime we cannot read
            7 a loss above --fail-if-loss · 8 nothing to measure · 9 the chain refused the change
            prove --set: also 4 when a row could not run · run: the program's own code, or 5 when the guard refused it
`
/** package.json sits two levels above the source and one above the bundle */
const PACKAGE = ['../package.json', '../../package.json']
  .map((p) => new URL(p, import.meta.url))
  .filter((u) => existsSync(u) && JSON.parse(readFileSync(u, 'utf8')).name === 'dryfork')[0]!

/** the page's fonts sit beside its source; the one-file report carries them inside */
const keepHtml = async (file: string | undefined, report: Report) => {
  if (!file) return
  await writeHtml(file, report, new URL('web/public/fonts/', PACKAGE))
  console.error(`  wrote ${file}`)
}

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

const READ = ['netuid', 'endpoint', 'no-cache', 'json']
/** which options each command takes: one that would be passed over in silence is a mistake to be told about */
const OPTIONS: Record<string, readonly string[]> = {
  'what-if': [...READ, ...CHANGES, 'block', 'mode', 'blocks', 'fail-if-loss', 'offline', 'snapshot', 'html'],
  upgrade: [...READ, 'from', 'to', 'wasm', 'no-migrations', 'fail-if-loss', 'offline', 'snapshot', 'html'],
  prove: [...READ, 'block', 'row', 'set', 'out', 'offline', 'snapshot'],
  up: [
    ...READ.filter((o) => o !== 'json'),
    'at',
    'port',
    'allow-origin',
    'offline',
    'snapshot',
    'wallet-home',
  ],
  snapshot: [...READ.filter((o) => o !== 'json'), 'block', 'from', 'snapshot', 'local-node', 'offline'],
  replay: READ.filter((o) => o !== 'netuid'),
  run: ['port', 'no-fence'],
  as: ['port', 'json'],
  delegate: ['port', 'json'],
  jump: ['port', 'json'],
  doctor: ['endpoint', 'json'],
}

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

/** a runtime of the user's own: read at once, so that a wrong path does not cost a minute */
const localBuild = (file: string) => {
  if (!existsSync(file)) throw new Usage(`--wasm: there is no file ${file}`)
  const code = new Uint8Array(readFileSync(file))
  // a plain module starts with "\0asm", a compressed one, as released, with the chain's own mark
  const magic = Buffer.from(code.subarray(0, 8)).toString('hex')
  if (!magic.startsWith('0061736d') && !magic.startsWith('52bc537646db8e05'))
    throw new Usage(`--wasm: ${file} is not a runtime: neither WebAssembly nor a compressed one`)
  return { code, name: basename(file) }
}

const release = (text: string | undefined, i: number): number => {
  if (text === undefined)
    throw new Usage(`upgrade needs --${i ? 'to' : 'from'}, for example --from v600 --to v601`)
  return parseVersion(text)
}
const describePair = (r: Report | PassedOver): string =>
  isPassedOver(r) ? `Runtime v${r.from} -> v${r.to}: passed over, ${r.skipped}` : describeReport(r)

async function callAs(
  node: Running,
  who: string,
  [call, ...args]: string[],
  json?: boolean,
): Promise<number> {
  if (!call) throw new Usage('as needs a call: dryfork as owner -- adminUtils.sudoSetTempo 114 360')
  const values = args.map((a) => {
    try {
      // big numbers stay text, so that no digit is lost
      return /^\d{16,}$/.test(a) ? a : JSON.parse(a)
    } catch {
      return a
    }
  })
  const r = await control<AsResult>(node, 'dryfork_as', { from: who, call, args: values })
  if (json) console.log(JSON.stringify(r, null, 2))
  if (r.error) throw new ChainRefused(`${r.call} from ${r.from}`, r.error)
  if (!json) console.log(`${r.call} from ${r.from} went through in block ${r.block} of the fork.`)
  return 0
}

/** blocks past the due one that we still wait: a block runs two epochs at most, the rest are put off */
const PUT_OFF = 10

async function jump(node: Running, json?: boolean): Promise<number> {
  const start = await control<JumpStart>(node, 'dryfork_jump')
  const say = (text: string) => console.error(`  ${text}`)
  if (start.route === 'trigger')
    say(`the owner asked for an epoch (trigger_epoch): the chain runs it after its freeze window`)
  else if (start.hidden)
    say(
      `subnet ${start.netuid} hides weights until they are revealed, so the chain will not run its epoch early`,
    )
  else if (start.refused) say(`the chain refused to run an epoch early: ${start.refused}`)
  say(`${start.blocksLeft} block${start.blocksLeft === 1 ? '' : 's'} to build; each takes seconds`)
  if (start.blocksLeft > 30) say(`"dryfork what-if" answers on the last real epoch without this wait`)

  let at: Pick<JumpStart, 'head' | 'lastEpoch' | 'blocksLeft'> = start
  for (let built = 1; at.lastEpoch === start.lastEpoch; built++) {
    if (built > start.blocksLeft + PUT_OFF)
      throw new NoEpoch(`the epoch of subnet ${start.netuid} did not run by block ${at.head}`)
    at = await control<JumpStart>(node, 'dryfork_block')
    say(`block ${at.head} (${built} of ${start.blocksLeft})`)
  }
  const done = { netuid: start.netuid, epochBlock: at.lastEpoch, head: at.head, route: start.route }
  if (json) console.log(JSON.stringify(done, null, 2))
  else console.log(`The epoch of subnet ${done.netuid} ran in block ${done.epochBlock} of the fork.`)
  return 0
}

async function doctor(endpoint?: string, json?: boolean): Promise<number> {
  const waits: string[] = []
  const guard = new Guard({ ...(endpoint && { endpoint }), onWait: (_, why) => waits.push(why) })
  try {
    const checks = await diagnose({ guard, waits })
    console.log(json ? JSON.stringify(checks, null, 2) : describeChecks(checks))
    return doctorCode(checks)
  } finally {
    await guard.close()
  }
}

async function delegate(node: Running, role: string, json?: boolean): Promise<number> {
  const r = await control<{ account: string; uid?: number; edits: Edit[] }>(node, 'dryfork_delegate', {
    role,
  })
  const command =
    r.uid === undefined
      ? `dryfork run -- btcli tx set-hyperparameter --netuid ${node.netuid} --name <name> --value <value> -w ${DEV_WALLET} --proxy-for ${r.account} --no-mev-shield`
      : `dryfork run -- python <your script>   # SetWeights(netuid=${node.netuid}, ..., for_hotkey="${r.account}"), signed by wallet "${DEV_WALLET}"`
  if (json) console.log(JSON.stringify({ ...r, command }, null, 2))
  else {
    console.log(`Edits we made on the fork:${r.edits.length ? '' : ' none, this was in place already'}`)
    for (const e of r.edits) console.log(`  ${e.label}  (${e.name})`)
    console.log(`\nNow the test wallet can act for ${r.account}:\n  ${command}`)
  }
  return 0
}

type Shared = { netuid: number; guard: Guard; cache?: DiskCache; onStep: (text: string) => void }

async function up(
  o: Shared & {
    at?: string | undefined
    port?: number | undefined
    origins?: string[] | undefined
    /** offline: the epoch the snapshot holds; the fork can only start just before it */
    keptEpoch?: number | undefined
  },
) {
  const { at = o.keptEpoch === undefined ? 'latest' : 'last-epoch', keptEpoch, ...rest } = o
  let block: number
  if (keptEpoch !== undefined) {
    if (at !== 'last-epoch' && at !== String(keptEpoch - 1))
      throw new Usage(
        `offline, the snapshot forks only just before its epoch: leave out --at, or use --at ${keptEpoch - 1}`,
      )
    block = keptEpoch - 1
  } else {
    const last = await lastEpoch(o.guard, o.netuid)
    block = at === 'latest' ? last.head : at === 'last-epoch' ? last.block - 1 : wholeNumber('at', at)
  }
  const node = await startNode({ ...rest, block })
  const forget = announce(node)
  console.log(`Local node ready: ${node.url}
  A fork of mainnet after block ${node.forkedAt}, runtime ${node.spec}, with its own genesis hash: a signature made here is worth nothing there.
  Edits we made: ${node.edits.map((e) => e.label).join('; ')}

  dryfork run -- btcli subnets list                     btcli and the SDK; their sockets reach this fork only
  dryfork delegate owner                                let the test wallet act for the owner of subnet ${o.netuid}
  dryfork as owner -- adminUtils.sudoSetTempo ${o.netuid} 360   one call as the owner, without a key

Ctrl+C stops it.`)
  await new Promise<void>((done) => {
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(s, () => done())
  })
  forget()
  await node.close()
  return 0
}

async function snapshotCommand(
  what: string,
  {
    folder,
    from,
    block,
    netuid,
    guard,
    onStep,
    localNode,
  }: Shared & {
    folder: string
    from?: string | undefined
    block?: number | undefined
    localNode?: boolean | undefined
  },
): Promise<number> {
  if (what === 'build') {
    const m = await buildSnapshot({ netuid, block, folder, guard, onStep, localNode })
    console.log(
      `Kept in ${folder}: ${describeSnapshot(m)}\nIts ${m.runs.length} runs give the same answers with the network off.`,
    )
    return 0
  }
  if (what === 'pull') {
    const url = from ?? servedAt(netuid)
    if (!url)
      throw new Usage(
        `snapshot pull needs --from <url>: the page serves no state of subnet ${netuid}, only of ${SERVED_SUBNETS.join(', ')}`,
      )
    console.log(`Kept in ${folder}: ${describeSnapshot(await pullSnapshot(url, folder))}`)
    return 0
  }
  if (what !== 'verify') throw new Usage('snapshot takes build, pull or verify')
  const { manifest, snapshot } = await readSnapshot(folder)
  const r = await verifySnapshot(snapshot, manifest, guard)
  console.log(
    `${describeSnapshot(manifest)}\nRead again from ${guard.endpoint}: ${r.sampled} values picked at random and all ${r.expected} stored after the epoch; ${r.different.length} differ.`,
  )
  if (r.different.length) throw new Integrity(`the chain has another value for ${r.different[0]}`)
  return 0
}

export async function main(argv: string[]): Promise<number> {
  const cut = argv.indexOf('--')
  const [own, theirs] = cut < 0 ? [argv, []] : [argv.slice(0, cut), argv.slice(cut + 1)]
  const { values, positionals } = parseArgs({
    args: own,
    allowPositionals: true,
    options: {
      netuid: { type: 'string' },
      block: { type: 'string' },
      mode: { type: 'string' },
      blocks: { type: 'string' },
      ...(Object.fromEntries(CHANGES.map((c) => [c, { type: 'string', multiple: true }])) as Record<
        (typeof CHANGES)[number],
        { type: 'string'; multiple: true }
      >),
      'fail-if-loss': { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      wasm: { type: 'string' },
      'no-migrations': { type: 'boolean' },
      row: { type: 'string' },
      out: { type: 'string' },
      at: { type: 'string' },
      port: { type: 'string' },
      'no-fence': { type: 'boolean' },
      snapshot: { type: 'string' },
      offline: { type: 'boolean' },
      'local-node': { type: 'boolean' },
      'allow-origin': { type: 'string', multiple: true },
      'wallet-home': { type: 'string' },
      endpoint: { type: 'string' },
      json: { type: 'boolean' },
      html: { type: 'string' },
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
  const [command, second, ...rest] = positionals
  const kinds: Record<string, number> = {
    snapshot: 1,
    replay: 1,
    as: 1,
    delegate: 1,
    jump: 0,
    doctor: 0,
    up: 0,
    run: 0,
    prove: 0,
    upgrade: 0,
    'what-if': 0,
  }
  const takes = Object.hasOwn(kinds, command!) ? kinds[command!]! : -1
  if (takes < 0 || rest.length || (second !== undefined) !== (takes === 1))
    throw new Usage(`unknown command: ${positionals.join(' ')}`)
  if (cut >= 0 && command !== 'run' && command !== 'as')
    throw new Usage(`${command} takes nothing after "--"`)

  const known = [...OPTIONS[command!]!, 'help', 'version']
  const foreign = Object.keys(values).filter((k) => !known.includes(k))
  if (foreign.length) throw new Usage(`${command} has no option ${foreign.map((k) => `--${k}`).join(', ')}`)

  const port = values.port === undefined ? undefined : wholeNumber('port', values.port)
  if (command === 'run') return runGuarded(theirs, findRunning(port), { fenced: !values['no-fence'] })
  if (command === 'jump') return jump(findRunning(port), values.json)
  if (command === 'doctor') return doctor(values.endpoint, values.json)
  if (command === 'as' || command === 'delegate') {
    const node = findRunning(port)
    return command === 'as'
      ? callAs(node, second!, theirs, values.json)
      : delegate(node, second!, values.json)
  }

  // everything typed is read before anything is fetched: a mistake should not cost a minute
  const listed = command === 'prove' && (values.row !== undefined || values.set !== undefined)
  const rows = listed
    ? pickRows(proofList(new URL('evidence/', PACKAGE)), {
        ...(values.row !== undefined && { row: values.row }),
        ...(values.set?.[0] !== undefined && { set: values.set[0] }),
      })
    : []
  const past = command === 'replay' ? Number(second) : undefined
  if (past !== undefined && !(/^\d+$/.test(second!) && past > 1))
    throw new Usage(`replay needs a block number, for example: dryfork replay 9780113`)
  const netuid = listed || past ? 0 : wholeNumber('netuid', values.netuid)
  const limit = lossLimit(values['fail-if-loss'])
  const change = command === 'what-if' ? parseChange(changeText(values)) : undefined
  const build = command === 'upgrade' && values.wasm !== undefined ? localBuild(values.wasm) : undefined
  if (build && (values.from !== undefined || values.to !== undefined))
    throw new Usage("--wasm takes the place of --from and --to: the control runs the block's own runtime")
  if (values['no-migrations'] && !build) throw new Usage('--no-migrations needs --wasm')
  const versions = command === 'upgrade' && !build ? ([values.from, values.to] as const).map(release) : []
  const block =
    (command === 'prove' && !listed) || values.block !== undefined
      ? wholeNumber('block', values.block)
      : undefined
  if (values.mode !== undefined && values.mode !== 'tempo' && values.mode !== 'rewind')
    throw new Usage(`--mode is rewind or tempo, not "${values.mode}"`)
  const tempo = values.mode === 'tempo'
  if (values.blocks !== undefined && !tempo) throw new Usage('--blocks needs --mode tempo')
  if (tempo && (values.offline || values.snapshot))
    throw new Usage('--mode tempo reads what other subnets need too: no snapshot holds that')
  const blocks = values.blocks === undefined ? undefined : wholeNumber('blocks', values.blocks)
  const canUseSnapshot = command === 'what-if' || command === 'up' || (command === 'prove' && !listed)
  if (!canUseSnapshot && (values.offline || (values.snapshot && command !== 'snapshot')))
    throw new Usage(
      `${command}${listed ? ' with --row or --set' : ''} reads from the node: it has no --offline or --snapshot`,
    )
  const say = (text: string) => console.error(`  ${text}`)
  const shipped = fileURLToPath(new URL(`snapshots/${netuid}/`, PACKAGE))
  const pulling = command === 'snapshot' && second === 'pull'
  const building = command === 'snapshot' && second === 'build'
  // the state that comes with the package, or else what `snapshot pull` fetched
  const folder =
    values.snapshot ?? (building || (!pulling && existsSync(shipped)) ? shipped : pulledTo(netuid))
  if (canUseSnapshot && values.offline && !values.snapshot && !existsSync(folder))
    throw new Usage(
      servedAt(netuid)
        ? `the state of subnet ${netuid} is not on this machine yet. Get it once, then run this again: dryfork snapshot pull --netuid ${netuid}`
        : `there is no saved state of subnet ${netuid}. Run it without --offline, or save one: dryfork snapshot build --netuid ${netuid}`,
    )
  const kept = canUseSnapshot && (values.offline || values.snapshot) ? await readSnapshot(folder) : undefined
  if (kept && (kept.manifest.netuid !== netuid || (block ?? kept.manifest.block) !== kept.manifest.block))
    throw new Usage(`this snapshot holds ${describeSnapshot(kept.manifest)}`)
  if (kept) say(`snapshot: ${describeSnapshot(kept.manifest)}${values.offline ? '; network off' : ''}`)
  const node = new Guard({
    ...(values.endpoint && { endpoint: values.endpoint }),
    onWait: (s, why) => say(`waiting ${s} s: ${why}`),
  })
  const guard = kept ? new Guard({ upstream: kept.snapshot.over(values.offline ? undefined : node) }) : node
  const cache = values['no-cache'] || kept ? undefined : new DiskCache()
  const reading = { guard, ...(cache && { cache }), onStep: say }
  const shared = { netuid, ...reading }
  try {
    if (past) {
      const replay = await replayBlock({ ...reading, block: past })
      console.log(values.json ? JSON.stringify(replay, null, 2) : describeReplay(replay))
      return 0
    }
    if (command === 'snapshot')
      return await snapshotCommand(second!, {
        folder,
        from: values.from,
        block,
        localNode: values['local-node'],
        ...shared,
      })
    if (command === 'up' && values['wallet-home'] !== undefined) await writeDevWallet(values['wallet-home'])
    if (command === 'up')
      return await up({
        ...shared,
        at: values.at,
        port,
        origins: values['allow-origin'],
        ...(kept && values.offline && { keptEpoch: kept.manifest.block }),
      })
    if (change) {
      const at = kept?.manifest.block ?? block
      const question = { ...shared, change, ...(at !== undefined && { block: at }) }
      if (tempo) {
        const report = await whatIfTempo({ ...question, ...(blocks !== undefined && { blocks }) })
        await keepHtml(values.html, report)
        console.log(values.json ? JSON.stringify(report, null, 2) : describeReport(report))
        return reportCode(report, limit)
      }
      const report = await whatIf({
        ...question,
        ...(kept &&
          values.offline && {
            asOf: `As of ${kept.manifest.builtAt.slice(0, 10)}, when the snapshot was made (run it without --offline to ask again):`,
          }),
      })
      await keepHtml(values.html, report)
      console.log(values.json ? JSON.stringify(report, null, 2) : describeReport(report))
      return reportCode(report, limit)
    }
    if (command === 'upgrade') {
      const reports = await upgrade({
        ...shared,
        ...(build
          ? { wasm: build, noMigrations: values['no-migrations'] === true }
          : { from: versions[0]!, to: versions[1]! }),
        ...(cache && { codes: cache.codes }),
      })
      for (const r of reports)
        if (!isPassedOver(r))
          await keepHtml(
            reports.length > 1 ? values.html?.replace(/(\.html)?$/, `-${r.runtime.spec}.html`) : values.html,
            r,
          )
      if (values.json) console.log(JSON.stringify(reports, null, 2))
      else console.log(reports.map(describePair).join('\n\n'))
      const codes = reports.map((r) => (isPassedOver(r) ? 0 : reportCode(r, limit)))
      return codes.includes(4) ? 4 : codes.includes(7) ? 7 : 0
    }
    if (listed) {
      const done: Map<string, ProofLine> = values.out ? finished(values.out) : new Map()
      const { version } = JSON.parse(readFileSync(PACKAGE, 'utf8'))
      for (const row of rows.filter((r) => !done.has(r.id))) {
        const line = await runRow(row, { ...reading, version: process.env.DRYFORK_COMMIT ?? version })
        if (values.out) append(values.out, line)
        console.log(values.json ? JSON.stringify(line) : describeLine(line))
        done.set(line.row, line)
      }
      // rows that were in the file already count as well
      const all = rows.map((r) => done.get(r.id)!)
      const bad = all.filter((l) => !isEqual(l))
      if (rows.length > 1)
        console.error(
          `${all.length} rows: ${all.length - bad.length} equal to mainnet${bad.length ? `; not equal or could not run: ${bad.map((l) => l.row).join(', ')}` : ''}`,
        )
      return bad.length ? 4 : 0
    }
    const proof = await proveEpoch({ ...shared, block: block! })
    console.log(values.json ? JSON.stringify(proof, null, 2) : describeProof(proof))
    return proof.verdict === 'different' ? 4 : 0
  } finally {
    await guard.close()
    await node.close()
  }
}
