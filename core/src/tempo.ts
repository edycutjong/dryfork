import { applyChange, Branches, changesNothing } from './apply.ts'
import type { Built, Fork } from './engine.ts'
import { buildBlock, effective, stored } from './engine.ts'
import { lastEpoch } from './epochs.ts'
import { NothingToMeasure, Usage } from './errors.ts'
import { Guard } from './guard.ts'
import { boolList, toNumber, u16List, u16le, u64le } from './keys.ts'
import type { Layer } from './layer.ts'
import { loadNextBlock } from './loader.ts'
import { epochMode, readPay } from './pay.ts'
import { checkControl, NoEpoch, openEpoch } from './prove.ts'
import { nextStep } from './report.ts'
import type { Report, Silent } from './report-types.ts'
import type { Hex } from './store.ts'
import type { Side, WhatIfOptions } from './whatif.ts'
import { baseReport, codeHash, sameSplit, whenToSend } from './whatif.ts'

/** a block pair takes many seconds, a whole tempo of them hours */
export const DEFAULT_BLOCKS = 36
/** an epoch can be put off when others are due in the same block */
const PUT_OFF = 5
const KEEP_EVERY = 10

export interface TempoOptions extends Omit<WhatIfOptions, 'asOf'> {
  /** how many blocks fill the pot before the epoch; a whole tempo at most */
  blocks?: number
}

type Tip = { number: number; hash: Hex; layer: Layer }

/** Validators that counted in one epoch and not in the next, by the chain's own lists. */
export async function fellSilent(f: Fork, netuid: number, was: Layer, is: Layer): Promise<Silent> {
  const sub = u16le(netuid)
  const list = async (layer: Layer, name: string) => boolList(await stored(layer, f.entry(name).key(sub)))
  const [active, still] = [await list(was, 'Active'), await list(is, 'Active')]
  const permits = await list(was, 'ValidatorPermit')
  const stake = u16List(await stored(was, f.entry('StakeWeight').key(sub)))
  const counted = active.flatMap((on, uid) => (on && permits[uid] ? [uid] : []))
  const silent = counted.filter((uid) => !still[uid])
  const sum = (uids: number[]) => uids.reduce((s, uid) => s + (stake[uid] ?? 0), 0)
  return {
    validators: silent.length,
    stakePercent: sum(counted) ? (100 * sum(silent)) / sum(counted) : 0,
  }
}

/**
 * Start after the subnet's last real epoch, when its pots are empty, let the chain fill them on both sides block by
 * block, and run the next epoch. The chain divides the output itself, so no rule of ours is in the answer. But mainnet
 * never had these blocks: they hold nobody's transactions and no new weights, and there is nothing to compare them with.
 */
export async function whatIfTempo(o: TempoOptions): Promise<Report> {
  const started = Date.now()
  const { netuid, change, guard = new Guard(), cache, onStep } = o
  const last = await lastEpoch(guard, netuid, o.block)
  if (o.block !== undefined && last.block !== o.block)
    throw new NoEpoch(
      `subnet ${netuid} had no epoch in block ${o.block}; the one before it ran in ${last.block}`,
    )
  const e = await openEpoch({ netuid, block: last.block, guard, cache }, onStep)
  const { f, real } = e
  const sub = u16le(netuid)
  const keep = () =>
    cache?.save(f.store).catch((err) => onStep?.(`could not keep the state for next time: ${err.message}`))
  const sending = o.send === false ? Promise.resolve(null) : whenToSend(guard, f, netuid, change, last.head)
  try {
    const tempo = toNumber(await effective(f, f.layer, 'Tempo', sub))
    const blocks = o.blocks ?? Math.min(DEFAULT_BLOCKS, tempo)
    if (!Number.isInteger(blocks) || blocks < 1 || blocks > tempo)
      throw new Usage(`--blocks takes 1 to ${tempo}: subnet ${netuid} runs its epoch every ${tempo} blocks`)

    const from: Built = await buildBlock(f, { number: f.block, hash: f.hash, layer: f.layer }, { like: real })
    const control = await checkControl(e, f.layer, from, onStep)
    onStep?.(`the epoch this starts after: ${control.equal} of ${control.entries} values equal mainnet's`)

    const branches = new Branches(f, from.layer)
    const epochBlock = last.block + blocks
    const early = blocks < tempo
    if (early)
      await branches.applyToBoth(
        `epoch asked for in block ${epochBlock}, before its time`,
        f.entry('PendingEpochAt').key(sub),
        `0x${[...u64le(epochBlock)].map((b) => b.toString(16).padStart(2, '0')).join('')}`,
      )
    const split = await applyChange(branches, netuid, change, {
      epochBlock,
      now: last.block,
      dividePots: false,
    })
    onStep?.(`change is in place after block ${last.block}: ${change.text}`)

    const tip = (layer: Layer): Tip => ({ number: last.block, hash: real.hash, layer })
    const tips: [Tip, Tip] = [tip(branches.control), tip(branches.changed)]
    const starts: [Layer, Layer] = [branches.control, branches.changed]
    const built: Built[] = []
    const ran = f.entry('LastMechansimStepBlock').key(sub)
    const did = async (b: Built) => toNumber(await stored(b.layer, ran)) === b.number
    for (let i = 1; ; i++) {
      await loadNextBlock(f, { layer: tips[0].layer, block: tips[0].number })
      for (const [side, at] of tips.entries()) {
        starts[side] = at.layer
        const b = await buildBlock(f, at)
        built[side] = b
        // the engine names a block it built by its number alone
        tips[side] = {
          number: b.number,
          hash: `0x${b.number.toString(16).padStart(64, '0')}`,
          layer: b.layer,
        }
      }
      if (i % 5 === 0 || i === blocks) onStep?.(`built ${i} of ${blocks} blocks on both sides`)
      if (i % KEEP_EVERY === 0) await keep()
      const done = await Promise.all(built.map(did))
      if (done[0] !== done[1])
        throw new NothingToMeasure(
          `the epoch ran in block ${last.block + i} on one side only, so the two pots do not hold the same blocks`,
        )
      if (done[0]) break
      if (i >= blocks + PUT_OFF) throw new NoEpoch(`the epoch did not run by block ${last.block + i}`)
    }
    const mechanisms = async (layer: Layer) =>
      toNumber(await effective(f, layer, 'MechanismCountCurrent', sub)) || 1
    const side = async (i: 0 | 1): Promise<Side> => ({
      f,
      start: starts[i],
      built: built[i]!,
      pay: await readPay(f, netuid, starts[i], built[i]!.layer),
      mode: await epochMode(f, starts[i], netuid),
      mechanisms: await mechanisms(starts[i]),
    })
    const [a, b] = [await side(0), await side(1)]
    const send = await sending
    const base = await baseReport({ e, a, b, branches, control, split, partly: true })
    const report: Report = {
      ...base,
      kind: 'change',
      mode: 'tempo',
      notForecast: `Block ${a.built.number} of a fork, ${base.pot.blocks} blocks after the last real epoch we start from. Mainnet never had these blocks. Not a forecast.`,
      tempo: {
        startedAfter: last.block,
        early,
        silent: {
          control: await fellSilent(f, netuid, from.layer, a.built.layer),
          changed: await fellSilent(f, netuid, from.layer, b.built.layer),
        },
      },
      pot: { ...base.pot, dividedAgain: false },
      runtime: { spec: f.spec, sha256: await codeHash(f), source: 'chain', migrations: 'none' },
      change: {
        kind: change.kind,
        text: change.text,
        moves: change.kind === 'setting' ? change.setting.moves : 'miners and validators',
        sender: change.kind === 'setting' ? change.setting.sender : change.kind === 'split' ? 'owner' : null,
        inForce: split ? sameSplit(split) : change.kind === 'setting' && changesNothing(f, branches.wrote),
        wrote: branches.wrote,
        realCase: {
          source: 'none',
          text: `No real case stands behind this mode${split ? '; the chain itself filled the pots under the new split' : ''}.`,
          cases: 0,
          equal: 0,
        },
      },
      send,
      next: '',
      timing: {
        seconds: (Date.now() - started) / 1000,
        requests: guard.requests,
        throttled: guard.throttled,
      },
    }
    return { ...report, next: nextStep(report) }
  } finally {
    await keep()
  }
}
