import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Cache, Report, Store, StoreData, Upstream } from '@dryfork/core'
import {
  applyChange,
  Branches,
  boolList,
  codeHash,
  describeReport,
  Guard,
  lastEpoch,
  loadNextBlock,
  mechanismIndexes,
  NodeUnavailable,
  nextStep,
  openEpoch,
  openFork,
  ownerOf,
  parseChange,
  plainText,
  readSplit,
  runEpoch,
  sendableFrom,
  slotReports,
  splitCall,
  stored,
  subnetName,
  toBig,
  tryBlocks,
  u16le,
  u64le,
  whatIf,
} from '@dryfork/core'
import { hexToU8a, u8aToHex } from '@polkadot/util'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'
import { reportDocument } from '../../core/src/view/index.ts'
import { payOff } from '../../scripts/pay-off.ts'
import { exitCode, reportCode } from '../src/main.ts'
import { readSnapshot } from '../src/snapshots.ts'

const at = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url))
const json = (path: string) => JSON.parse(readFileSync(at(path), 'utf8'))
const { manifest, snapshot } = await readSnapshot(at('snapshots/114/'))
const { netuid, block } = manifest
const guard = () => new Guard({ upstream: snapshot })
const ask = (text: string) =>
  whatIf({ netuid, block, guard: guard(), change: parseChange(text), send: false })
const ajv = new Ajv2020({ allErrors: true })
const LONG = 300_000

describe('published formats', () => {
  const report = ajv.compile(json('schemas/report.schema.json'))
  const proof = ajv.compile(json('schemas/proof.schema.json'))
  const facts = ajv.compile(json('schemas/snapshot.schema.json'))

  it(
    'a report',
    async () => {
      const r = await ask('--set epoch_consensus=null')
      expect(report(JSON.parse(JSON.stringify(r))), ajv.errorsText(report.errors)).toBe(true)
      // it cannot be made without these three
      for (const part of ['pot', 'edits', 'control']) expect(report({ ...r, [part]: undefined })).toBe(false)
    },
    LONG,
  )

  it('every report, proof row and snapshot in this repository', () => {
    for (const r of json('evidence/upgrade-pairs.json'))
      expect(report(r), ajv.errorsText(report.errors)).toBe(true)
    for (const f of readdirSync(at('evidence')).filter((f) => /^tempo-/.test(f)))
      expect(report(json(`evidence/${f}`)), `${f}: ${ajv.errorsText(report.errors)}`).toBe(true)
    for (const f of readdirSync(at('evidence')).filter((f) => f.startsWith('what-if-')))
      for (const { report: r } of json(`evidence/${f}`).runs.filter((x: any) => x.report))
        expect(report(r), `${f}: ${ajv.errorsText(report.errors)}`).toBe(true)
    for (const line of readFileSync(at('evidence/proof.jsonl'), 'utf8').split('\n').filter(Boolean))
      expect(proof(JSON.parse(line)), ajv.errorsText(proof.errors)).toBe(true)
    for (const n of readdirSync(at('snapshots')))
      expect(facts(json(`snapshots/${n}/manifest.json`)), ajv.errorsText(facts.errors)).toBe(true)
  })
})

describe('a change is in place when the epoch runs', () => {
  const run = async (text: string) => {
    const e = await openEpoch({ netuid, block, guard: guard() })
    const b = new Branches(e.f)
    await applyChange(b, netuid, parseChange(text))
    return { e, b, f: e.f }
  }

  it(
    '--stake: the funding is on both sides and leaves the control equal to mainnet',
    async () => {
      const r = await ask('--stake 0=+100')
      expect(r.control.misses).toEqual([])
      expect(r.edits.filter((x) => x.branch === 'both').length).toBeGreaterThan(0)
      expect(r.change.wrote.some((w) => /Alpha/.test(w.name))).toBe(true)
    },
    LONG,
  )

  it(
    '--stake with a minus: only the validator’s own coldkey takes it out, and nobody is funded',
    async () => {
      const r = await ask('--stake 0=-1')
      expect(r.control.misses).toEqual([])
      expect(r.edits.filter((x) => x.branch === 'both')).toEqual([])
      expect(r.change.wrote.some((w) => /Alpha/.test(w.name))).toBe(true)
    },
    LONG,
  )

  it(
    'a pot filled under two splits is refused with exit 8, and the first clean epoch is named',
    async () => {
      const e = await openEpoch({ netuid, block, guard: guard() })
      const b = new Branches(e.f)
      const last = manifest.block - 360
      const change = parseChange('--split miner=33,validator=rest')
      const { split } = await readSplit(e.f, b.control, netuid)
      const timer = (await splitCall(e.f, b.control, netuid, split)).timer!
      const write = async (at: number) => b.applyToBoth('the owner’s last change', timer, u8aToHex(u64le(at)))
      await write(last + 5)
      const refused = await applyChange(b, netuid, change).catch((x) => x)
      expect(exitCode(refused)).toBe(8)
      expect(refused.message).toContain(`due about block ${last + 720}`)
      // in the epoch's own block the pot was emptied first, so there it is one split
      const clean = new Branches(e.f)
      await clean.applyToBoth('the owner’s last change', timer, u8aToHex(u64le(last)))
      expect(await applyChange(clean, netuid, change)).toBeDefined()
    },
    LONG,
  )

  it(
    '--weights and --silence: the stored row is the new one on the changed side only',
    async () => {
      const rows = [{ validator: 0, mechanism: 0, weights: { 5: 1, 180: 3 } }]
      for (const [text, len] of [
        [`--weights ${JSON.stringify(rows)}`, 2],
        ['--silence 0', 0],
      ] as const) {
        const { e, b, f } = await run(text)
        const key = f.entry('Weights').key(u16le(netuid), u16le(0))
        const read = async (layer: typeof b.changed) =>
          (
            f.registry.createType('Vec<(u16, u16)>', hexToU8a((await stored(layer, key)) ?? '0x00')) as any
          ).toJSON()
        const [was, is] = [await read(b.control), await read(b.changed)]
        expect(was.length).toBeGreaterThan(0)
        if (text.startsWith('--weights')) {
          expect(is).toHaveLength(len)
          expect(is.map(([uid]: number[]) => uid)).toEqual([5, 180])
          expect(is[1][1]).toBe(65535)
        } else {
          const active = f.entry('LastUpdate').key(u16le(netuid))
          expect(await stored(b.changed, active)).not.toBe(await stored(b.control, active))
          // and the epoch leaves this validator out, on that side only
          const counts = async (start: typeof b.changed) =>
            boolList(
              await stored((await runEpoch(e, f, start)).built.layer, f.entry('Active').key(u16le(netuid))),
            )[0]
          expect([await counts(b.control), await counts(b.changed)]).toEqual([true, false])
        }
      }
    },
    LONG,
  )

  it(
    '--weights: the validator’s own hidden weights cannot open in this block and overwrite the row',
    async () => {
      const e = await openEpoch({ netuid, block, guard: guard() })
      const { f } = e
      const b = new Branches(f)
      const mine = (await stored(b.control, f.entry('Keys').key(u16le(netuid), u16le(0))))!
      const sealed = (who: string) => [...hexToU8a(who), ...u64le(1), 4, 7, ...u64le(1)]
      const key = `${f.entry('TimelockedWeightCommits').under(u16le(netuid))}${'00'.repeat(8)}` as const
      const both = u8aToHex(new Uint8Array([2 << 2, ...sealed(mine), ...sealed(`0x${'11'.repeat(32)}`)]))
      await b.applyToBoth(
        'weights are hidden first',
        f.entry('CommitRevealWeightsEnabled').key(u16le(netuid)),
        '0x01',
      )
      await b.applyToBoth('two validators’ hidden weights', key as `0x${string}`, both)
      const rows = [{ validator: 0, mechanism: 0, weights: { 5: 1 } }]
      await applyChange(b, netuid, parseChange(`--weights ${JSON.stringify(rows)}`))
      expect(await stored(b.control, key as `0x${string}`)).toBe(both)
      const left = await stored(b.changed, key as `0x${string}`)
      expect(left).toBe(u8aToHex(new Uint8Array([1 << 2, ...sealed(`0x${'11'.repeat(32)}`)])))
    },
    LONG,
  )

  it(
    'a slot’s stored values in the report are those of the two blocks',
    async () => {
      const { e, b, f } = await run('--set epoch_consensus=null')
      const [one, two] = [await runEpoch(e, f, b.control), await runEpoch(e, f, b.changed)]
      const slots = await slotReports(netuid, one, two)
      const list = async (name: string, side: typeof one, type: string) =>
        (
          f.registry.createType(
            `Vec<${type}>`,
            hexToU8a((await stored(side.built.layer, f.entry(name).key(u16le(netuid))))!),
          ) as any
        ).toJSON()
      for (const [name, field, type] of [
        ['Dividends', 'dividends', 'u16'],
        ['ValidatorTrust', 'validatorTrust', 'u16'],
        ['ValidatorPermit', 'validatorPermit', 'bool'],
      ] as const) {
        const [before, after] = [await list(name, one, type), await list(name, two, type)]
        for (const s of slots) expect(s.values[field]).toEqual({ before: before[s.uid], after: after[s.uid] })
      }
      const incentive = f.entry('Incentive').key(u16le(mechanismIndexes(netuid, 1)[0]!))
      const paid: any = f.registry.createType(
        'Vec<u16>',
        hexToU8a((await stored(one.built.layer, incentive))!),
      )
      for (const s of slots) expect(s.mech[0]!.values.incentive!.before).toBe(paid[s.uid].toNumber())
    },
    LONG,
  )
})

describe('when the owner may send it', () => {
  it(
    'inside the freeze window the answer is the epoch’s own block, tried out on the runtime',
    async () => {
      const head = block - 5
      const f = await openFork({ block: head, guard: guard() })
      const send = (text: string) => sendableFrom(guard(), f, netuid, parseChange(text), head)
      const split = await send('--split miner=33,validator=rest')
      expect(split).toMatchObject({ status: 'later', head, fromBlock: block })
      const setting = await send('--set activity_cutoff_factor=1000')
      expect(setting).toMatchObject({ status: 'later', head, fromBlock: block })
      // the two settings have waits of their own
      expect(setting!.wait).not.toBe(split!.wait)
    },
    LONG,
  )
})

describe('a wait we work out wrongly', () => {
  it(
    'gives no number: the chain must refuse one block earlier, both times',
    async () => {
      const { head } = await lastEpoch(guard(), netuid)
      const f = await openFork({ block: head, guard: guard() })
      const from = await ownerOf(f, f.layer, netuid)
      const { split } = await readSplit(f, f.layer, netuid)
      const call = await splitCall(f, f.layer, netuid, split)
      const right = await tryBlocks(f, netuid, head, { ...call, from })
      expect(right.status).toBe('now')
      // a wait longer than the chain's own: it would take the second call earlier than we say
      expect((await tryBlocks(f, netuid, head, { ...call, from, wait: 'mechanisms' })).status).toBe(
        'unconfirmed',
      )
      // a clock the chain does not look at: it would take the first call earlier than we say
      const other = f.entry('LastUpdate').key(u16le(9999))
      const layer = f.layer.fork([[other, u8aToHex(u64le(head - 100))]])
      const late = await tryBlocks({ ...f, layer }, netuid, head, { ...call, from, timer: other })
      expect(late.status).toBe('unconfirmed')
    },
    LONG,
  )
})

describe('small losses count', () => {
  it(
    'a loss below the list’s 1% is in the last line and in the CI check',
    async () => {
      const r = await ask('--split owner=18,validator=11,miner=rest')
      const miners = r.slots.filter((s) => s.role.includes('miner') && s.after < s.before)
      expect(miners.length).toBeGreaterThan(5)
      expect(miners.every((s) => Math.abs(s.pct!) < 1)).toBe(true)
      expect(r.next).toContain('less than 1%')
      expect(describeReport(r)).toContain('Not listed, because it is less than 1%')
      expect(reportCode(r, 0.5)).toBe(7)
      expect(reportCode(r, 1)).toBe(0)
    },
    LONG,
  )

  it(
    'what is paid adds up to what the subnet put out',
    async () => {
      const r = await ask('--set epoch_consensus=null')
      const { miners, withheld, validators, owner, neverPaidPercent } = r.totals
      // subnet 114 puts out one alpha per block and its split leaves nothing out
      for (const side of ['before', 'after'] as const)
        expect(miners[side] + withheld[side] + validators[side] + owner[side]).toBeCloseTo(r.pot.blocks, 2)
      expect(neverPaidPercent).toBeCloseTo(0, 3)
    },
    LONG,
  )

  it(
    'nobody is told to send what is not a call of an owner',
    async () => {
      expect((await ask('--silence 0')).next).not.toContain('before you send this')
      expect((await ask('--set kappa=40000')).next).not.toContain('before you send this')
    },
    LONG,
  )
})

describe('things that go wrong', () => {
  it(
    'a setting that acts elsewhere is exit 8, and what the chain refuses is exit 9 with its reason',
    async () => {
      const e = await ask('--set alpha_values=45875,58982').catch((x) => x)
      expect(exitCode(e)).toBe(9)
      expect(e.message).toContain('LiquidAlphaDisabled')
      let elsewhere: unknown
      try {
        parseChange('--set tempo=100')
      } catch (x) {
        elsewhere = x
      }
      expect(exitCode(elsewhere)).toBe(8)
    },
    LONG,
  )

  it(
    'a node lost while loading: what was read is kept, and the next try asks only for the rest',
    async () => {
      const kept = new Map<string, StoreData>()
      const cache: Cache = {
        load: async (s: Store) => {
          const d = kept.get(s.hash)
          if (d) s.fromData(structuredClone(d))
          return d !== undefined
        },
        save: async (s: Store) => void kept.set(s.hash, structuredClone(s.toData())),
      }
      const node = (answers: number) => {
        const up: Upstream & { asked: number } = {
          asked: 0,
          send: (m, p) => {
            if (++up.asked > answers) throw new NodeUnavailable('gone')
            return snapshot.send(m, p)
          },
        }
        return up
      }
      const whole = node(Number.POSITIVE_INFINITY)
      await openEpoch({ netuid, block, guard: new Guard({ upstream: whole }) })
      const first = openEpoch({ netuid, block, guard: new Guard({ upstream: node(90) }), cache })
      await expect(first).rejects.toMatchObject({ name: 'NodeUnavailable' })
      const again = node(Number.POSITIVE_INFINITY)
      const e = await openEpoch({ netuid, block, guard: new Guard({ upstream: again }), cache })
      expect(again.asked).toBeLessThan(whole.asked - 60)
      expect((await loadNextBlock(e.f)).due).toContain(netuid)
    },
    LONG,
  )

  it('a subnet that does not exist, and a state the node threw away, are exit 2 and say what there is', async () => {
    const node = (send: Upstream['send']) => new Guard({ upstream: { send } })
    const g = node(async (m, p) => {
      if (m === 'chain_getFinalizedHead') return '0xfe'
      if (m === 'chain_getHeader') return { number: '0x64' }
      if (m === 'state_getKeysPaged') return ['0100', '0700'].map((x) => (p as string[])[0] + x)
      expect((p as unknown[])[1]).toBe('0xfe') // read at the finalized block, not at the newest one
      return [{ changes: (p as string[][])[0]!.map((k) => [k, null]) }]
    })
    const e = await lastEpoch(g, 999).catch((x) => x)
    expect(e.message).toContain('no subnet 999')
    expect(e.message).toContain('from 1 to 7')
    expect(exitCode(e)).toBe(2)
    const old = await node(async () => {
      throw new Error('4003: Client error: Api called for an unknown Block: State already discarded for 0x12')
    })
      .send('state_getStorage', [])
      .catch((x) => x)
    expect(exitCode(old)).toBe(2)
    expect(old.message).toContain('archive node')
  })
})

describe('a read that fails while the runtime runs', () => {
  it(
    'keeps its own exit code: 6 for what the snapshot lacks, 3 for a lost node',
    async () => {
      const lacks = await ask('--stake 200=+1000000').catch((x) => x)
      expect([lacks.name, exitCode(lacks)]).toEqual(['OfflineRead', 6])
      // the node answers everything but the first read the runtime makes by itself
      const upstream: Upstream = {
        send: async (m, p) => {
          try {
            return await snapshot.send(m, p)
          } catch {
            throw new NodeUnavailable('gone')
          }
        },
      }
      const change = parseChange('--stake 200=+1000000')
      const lost = await whatIf({ netuid, block, guard: new Guard({ upstream }), change, send: false }).catch(
        (x) => x,
      )
      expect([lost.name, exitCode(lost)]).toEqual(['NodeUnavailable', 3])
    },
    LONG,
  )
})

describe('a value that is in force already', () => {
  it.each(['--split miner=rest', '--split owner=18,validator=10.5,miner=rest', '--set yuma3_enabled=off'])(
    '%s: the report says that sending it changes nothing, and counts no rounding as a loss',
    async (text) => {
      const r = await ask(text)
      expect(r.change.inForce).toBe(true)
      expect(r.next).toContain('already in force')
      expect(reportCode(r, 0)).toBe(0)
    },
    LONG,
  )
  it(
    'is not said of a real change',
    async () => {
      expect((await ask('--set yuma3_enabled=on')).change.inForce).toBe(false)
    },
    LONG,
  )
})

it(
  'the snapshot carries the released binary',
  async () => {
    const f = await openFork({ block: block - 1, guard: guard() })
    const pairs = json('evidence/upgrade-pairs.json') as Report[]
    expect(await codeHash(f)).toBe(pairs.find((r) => r.runtime.spec === f.spec)!.runtime.sha256)
  },
  LONG,
)

describe('answers that must be refused', () => {
  it(
    'pots that do not hold what the chain made since the last epoch',
    async () => {
      const e = await openEpoch({ netuid, block, guard: guard() })
      const b = new Branches(e.f)
      const pot = e.f.entry('PendingServerEmission').key(u16le(netuid))
      const half = toBig(await stored(b.control, pot)) / 2n
      await b.applyToBoth('half the miners’ pot gone', pot, u8aToHex(u64le(half)))
      const refused = await applyChange(b, netuid, parseChange('--split miner=33,validator=rest')).catch(
        (x) => x,
      )
      expect(exitCode(refused)).toBe(8)
      expect(refused.message).toContain('cannot be divided again')
    },
    LONG,
  )

  it(
    'a name full of commands, read from the chain itself',
    async () => {
      const f = await openFork({ block: block - 1, guard: guard() })
      const entry = f.entry('SubnetIdentitiesV3')
      const text = new TextEncoder().encode('\u001b[2J\n::set-output name=a:::b')
      // the first field of an identity is its name, with its length before it; the fields after it stay empty
      const raw = u8aToHex(new Uint8Array([text.length << 2, ...text, ...new Array(7).fill(0)]))
      const layer = f.layer.fork([[entry.key(u16le(netuid)), raw]])
      const name = await subnetName({ ...f, layer }, netuid)
      expect(name).toContain('set-output')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: none may be left
      expect(name).not.toMatch(/[\u0000-\u001f]|::/)
    },
    LONG,
  )
})

describe('what a report says', () => {
  const [first] = json('evidence/upgrade-pairs.json') as Report[]

  it('shows markup in text from the chain as text, not as markup', () => {
    const hostile = '<img src=x onerror=alert(1)>"\'&'
    const html = reportDocument({ ...first!, subnetName: hostile })
    expect(html).toContain('&#60;img src=x onerror=alert(1)&#62;')
    expect(html).not.toContain('<img')
  })
  const real: Report[] = readdirSync(at('evidence'))
    .filter((f) => f.startsWith('what-if-'))
    .flatMap((f) => json(`evidence/${f}`).runs.flatMap((x: any) => (x.report ? [x.report as Report] : [])))

  it('its pay adds up to the pots, on every subnet we ran', () => {
    const { tolerance } = json('evidence/pay-tolerance.json')
    expect(new Set(real.map((r) => r.netuid)).size).toBeGreaterThanOrEqual(4)
    for (const r of real) for (const off of payOff(r)) expect(Math.abs(off)).toBeLessThanOrEqual(tolerance)
  })

  it('subnet 44: the first mechanism has no share, and every paid miner comes from the second', () => {
    const slots = real.filter((r) => r.netuid === 44).flatMap((r) => r.slots)
    const paid = slots.filter((s) => s.parts.miner.before > 0)
    expect(paid.length).toBeGreaterThan(0)
    for (const s of paid) {
      expect(s.mech.map((m) => m.id)).toEqual([0, 1])
      expect(s.mech[0]!.before).toBe(0)
      expect(s.mech[1]!.before).toBeCloseTo(s.parts.miner.before, 8)
    }
  })

  it('ends with what to do', () => {
    expect(real.length).toBeGreaterThan(8)
    for (const r of real) {
      const text = nextStep(r)
      const lose = r.slots.filter((s) => s.after < s.before).length
      if (lose) expect(text).toMatch(/^\d+ slots? would lose.*(Tell|Talk to) them before/)
      else expect(text).toMatch(/^No slot/)
    }
    const wrong = { ...real[0]!, control: { ...real[0]!.control, misses: [{} as any] } }
    expect(nextStep(wrong)).toMatch(/^Do not act on this report/)
  })

  it('a release that changes only the pots is not "no change"', () => {
    expect(nextStep(first!)).toContain('No change')
    const { fill } = first!
    const moved = { ...fill!.changed, miner: fill!.changed.miner * 1.1 }
    const text = nextStep({ ...first!, fill: { control: fill!.control, changed: moved } })
    expect(text).not.toContain('No change')
    expect(text.toLowerCase()).toContain('pot')
  })

  it('a name written by the subnet’s owner stays inert text in a terminal and in a CI log', () => {
    const name = plainText('\u001b[2J\u001b]0;x\u0007<img src=x>\n::set-output name=a::b\u202e\r')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: none may be left
    expect(name).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]|::/)
    const lines = describeReport({ ...first!, subnetName: name }).split('\n')
    expect(lines.some((l) => l.trimStart().startsWith('::'))).toBe(false)
  })
})

describe('the unchanged side is told first', () => {
  it(
    'its comparison with mainnet arrives before the epoch with the change has run',
    async () => {
      const seen: string[] = []
      const change = parseChange('--set epoch_consensus=null')
      const r = await whatIf({
        ...{ netuid, block, guard: guard(), change, send: false },
        onStep: (text) => seen.push(text),
        onChecked: ({ entries, equal }) => seen.push(`checked ${equal}/${entries}`),
      })
      const told = seen.indexOf(`checked ${r.control.equal}/${r.control.entries}`)
      expect(told).toBeGreaterThan(seen.findIndex((x) => x.endsWith('unchanged')))
      expect(seen.indexOf('ran it again with the change')).toBeGreaterThan(told)
      expect(r.control.equal).toBe(r.control.entries)
    },
    LONG,
  )
})
