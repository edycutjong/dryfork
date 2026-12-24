import { applyChange, Branches, hiddenWeights, settingCall, timersOf } from './apply.ts'
import { applyCall, storageName } from './calls.ts'
import type { Change, Setting } from './change.ts'
import { parseChange, SETTINGS } from './change.ts'
import type { Cache, Fork } from './engine.ts'
import { mainnetBlock, openFork, stored } from './engine.ts'
import { Integrity } from './errors.ts'
import { Guard } from './guard.ts'
import { u16le } from './keys.ts'
import { loadForCall, loadNextBlock } from './loader.ts'
import type { Steps } from './prove.ts'
import { checkControl, openEpoch } from './prove.ts'
import type { ControlCheck, SlotReport } from './report-types.ts'
import type { Comparison } from './results.ts'
import type { Hex } from './store.ts'
import type { Side } from './whatif.ts'
import { runEpoch, slotReports } from './whatif.ts'

/** One owner's change as the chain's own record has it (evidence/proof-changes-v1.json). */
export interface ChangeRow {
  netuid: number
  /** the chain's name for the setting */
  setting: string
  /** the block of the owner's call, and the first epoch after it */
  call: number
  epoch: number
  before: Hex | null
  after: Hex | null
  /** false: the list holds no value for this row */
  changed: boolean
}

export interface ChangeProof extends Omit<ControlCheck, 'checked'> {
  netuid: number
  block: number
  blockHash: Hex
  spec: number
  epochMode: 'yuma' | 'null'
  absent: string[]
  verdict: 'equal' | "equal with the block's transactions" | 'different' | 'made no difference'
  realChange: {
    setting: string
    call: number
    /** the change as an owner would type it, read from the owner's own transaction */
    text: string
    /** entries the call wrote, put back to what they were before it */
    putBack: string[]
    /** entries something else changed again before the epoch; they stay as mainnet had them */
    leftAlone: string[]
    /** hidden weights put aside for the call only: they arrived after the owner's real call */
    hiddenAside: number
    /** result values that differ between the epoch with and without the change */
    changedEntries: number
  }
  /** slots whose pay the owner's change moved, against the same epoch without it */
  slots: SlotReport[]
  /** the epoch run without the change and with it, for whoever wants more than the slots that moved */
  sides: { without: Side; withIt: Side }
  loadSeconds: number
  seconds: number
  requests: number
  throttled: number
}

const settingOf = (row: ChangeRow): Setting => {
  // the split between mechanisms has a timer of another kind, so its row names the entry
  const found = SETTINGS.find((s) => s.timer === row.setting || (!s.timer && s.entry === row.setting))
  if (!found) throw new Integrity(`dryfork does not know the setting ${row.setting}`)
  return found
}

/** calls can sit inside a proxy, a batch or a multisig */
function* callsIn(call: any): Generator<any> {
  yield call
  for (const arg of call.args ?? []) {
    const inner = Array.isArray(arg) ? arg : [arg]
    for (const c of inner) if (c?.section && c?.method) yield* callsIn(c)
  }
}

/** The value the owner really sent, as text for the same parser a user's change goes through. */
async function sentText(f: Fork, row: ChangeRow, setting: Setting, extrinsics: Hex[]): Promise<string> {
  for (const raw of extrinsics) {
    let tx: any
    try {
      tx = f.registry.createType('Extrinsic', raw)
    } catch {
      continue // a transaction type of its own; the owner's call is not in one
    }
    for (const call of callsIn(tx.method)) {
      if (call.section !== 'adminUtils' || call.method !== setting.call) continue
      if (Number(call.args[0]) !== row.netuid) continue
      const value = call.args[1].toJSON()
      const typed = typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value).toLowerCase()
      return `--set ${setting.name}=${typed}`
    }
  }
  throw new Integrity(`block ${row.call} holds no call that sets ${row.setting} on subnet ${row.netuid}`)
}

const differ = (a: Comparison, b: Comparison): number => {
  const ours = (c: Comparison) => new Map(c.differences.map((d) => [d.name + d.key, d.fork]))
  const [x, y] = [ours(a), ours(b)]
  // a value in neither list equals mainnet on both sides
  return [...new Set([...x.keys(), ...y.keys()])].filter(
    (k) => !(x.has(k) && y.has(k) && x.get(k) === y.get(k)),
  ).length
}

export interface ChangeProofOptions {
  guard?: Guard
  cache?: Cache
  onStep?: Steps
  /** for tests: what to do in place of the change step */
  change?: (b: Branches, netuid: number, change: Change) => Promise<unknown>
}

/**
 * Make a real owner's change again, through the path a user's change takes, and compare the epoch after it with what
 * mainnet then paid. Mainnet's state before that epoch already holds the owner's value, so it is taken out first;
 * which entries the call wrote is learned on the state before the call.
 */
export async function proveChange(row: ChangeRow, o: ChangeProofOptions = {}): Promise<ChangeProof> {
  const started = Date.now()
  const { cache, onStep } = o
  const guard = o.guard ?? new Guard()
  const { netuid } = row
  const setting = settingOf(row)
  const consensus = setting.name === 'epoch_consensus'

  const early = await openFork({ block: row.call - 1, guard, ...(cache && { cache }) })
  if (consensus) await loadNextBlock(early, { netuids: [netuid] })
  else await loadForCall(early, netuid)
  const text = await sentText(early, row, setting, (await mainnetBlock(guard, row.call)).extrinsics)
  const change = parseChange(text) as Extract<Change, { kind: 'setting' }>
  const owner = await settingCall(early, early.layer, netuid, setting, change.value)
  const learned = await applyCall(early, early.layer, {
    from: owner.from,
    call: owner.call,
    lift: timersOf(early, netuid, owner.timer).map(({ key, value }) => [key, value] as const),
  })
  if (learned.error) throw new Error(`the owner's call fails on the block before it: ${learned.error}`)
  await cache?.save(early.store)
  onStep?.(`the owner sent ${text} in block ${row.call}; it wrote ${learned.wrote.length} entries`)

  const e = await openEpoch({ netuid, block: row.epoch, guard, cache }, onStep)
  const { f } = e
  const loadSeconds = (Date.now() - started) / 1000
  const pallet = f.entry('SubtensorModule.Keys').prefix.slice(0, 34)
  const putBack: [Hex, Hex | null][] = []
  const leftAlone: string[] = []
  await f.store.loadKeys(learned.wrote.map(([k]) => k))
  for (const [key, wrote] of learned.wrote) {
    if (!key.startsWith(pallet)) continue // the fee and the like
    const before = await stored(early.layer, key)
    if (key === owner.timer) putBack.push([key, before])
    else if (before === wrote) continue
    else if ((await stored(f.layer, key)) === wrote) putBack.push([key, before])
    else leftAlone.push(storageName(f, key))
  }
  const start = f.layer.fork(putBack)
  const at = f.entry(setting.entry).key(u16le(netuid))
  // rows 5 and 11 of the list name the setting's timer, not its entry, so it holds no value for them: the call tells
  const was = row.changed ? row.before : await stored(early.layer, at)
  const became = row.changed ? row.after : new Map(learned.wrote).get(at)
  if (became === undefined) throw new Integrity(`the owner's call did not write ${setting.entry}`)
  if ((await stored(start, at)) !== was)
    throw new Integrity(`after the put-back ${setting.entry} is not what it was before the owner's call`)

  const b = new Branches(f, start)
  const hidden = consensus ? await hiddenWeights(f, start, netuid) : []
  b.putAside = hidden.map((key) => ({ label: 'hidden weights sent after the real call', key, value: null }))
  await (o.change ?? applyChange)(b, netuid, change)
  if (!o.change && (await stored(b.changed, at)) !== became)
    throw new Integrity(`the change wrote another value to ${setting.entry} than the owner's call did`)

  const withIt = await runEpoch(e, f, b.changed)
  const without = await runEpoch(e, f, b.control)
  onStep?.(`ran the epoch of block ${row.epoch} with the change and without it`)
  const check = await checkControl(e, b.changed, withIt.built, onStep)
  const bare = await checkControl(e, b.control, without.built, undefined, { replay: false })
  await cache
    ?.save(f.store)
    .catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`))
  const changedEntries = differ(check.alone, bare.alone)
  const equal = check.misses.length === 0
  const { comparison, alone: _, checked: __, ...counts } = check
  return {
    netuid,
    block: row.epoch,
    blockHash: e.real.hash,
    spec: f.spec,
    epochMode: withIt.mode,
    absent: comparison.absent,
    verdict: !equal
      ? 'different'
      : changedEntries === 0
        ? 'made no difference'
        : check.transactions
          ? "equal with the block's transactions"
          : 'equal',
    ...counts,
    realChange: {
      setting: row.setting,
      call: row.call,
      text,
      putBack: putBack.map(([k]) => storageName(f, k)),
      leftAlone,
      hiddenAside: hidden.length,
      changedEntries,
    },
    slots: (await slotReports(netuid, without, withIt)).filter((s) => s.moved),
    sides: { without, withIt },
    loadSeconds,
    seconds: (Date.now() - started) / 1000,
    requests: guard.requests,
    throttled: guard.throttled,
  }
}
