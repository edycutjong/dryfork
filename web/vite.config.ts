import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { outcome, plainChange, type Report, STYLE } from '../core/src/view/index.ts'
import {
  lastSlide,
  moves,
  type OwnerCase,
  ownerCase,
  type ProofRow,
  proof,
  reach,
  show,
  still,
  subnets128,
  terminal,
  upgrade,
} from './pictures.ts'
import { sheet } from './src/sheet.ts'

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url))
const text = (p: string) => readFileSync(page(p), 'utf8')
const n = (x: number) => x.toLocaleString('en-US')

/** every number and picture of the pages comes from the evidence itself, at every build; the newest line of a row stands */
const lines = text('../evidence/proof.jsonl').split('\n').filter(Boolean)
const rows = [...new Map(lines.map((l) => JSON.parse(l) as ProofRow).map((r) => [String(r.row), r])).values()]
/** the two lists of changes that owners really made: settings, and the split between mechanisms */
const owners = (r: ProofRow) => r.set === 'C' || r.set === 'M'
const epochs = rows.filter((r) => !owners(r))
const changes = rows.filter(owners)
const same = (r: ProofRow) => r.equal === r.entries
const report = (netuid: number, change: string): Report =>
  JSON.parse(text(`public/data/${netuid}/reports.json`)).runs.find((r: { text: string }) => r.text === change)
    .report
const lead = report(44, '--set mechanism_split=32768,32767')
const split114 = report(114, '--split owner=18,validator=41,miner=rest')
/** the owner change shown slot by slot: the one of the two lists that moved most slots by the setting the page leads with */
const shown: OwnerCase = JSON.parse(text('../evidence/owner-case-107.json'))
const clients = JSON.parse(text('../evidence/clients.json'))

const FILL: Record<string, () => string> = {
  STYLE: () => STYLE,
  HERO: () => still(sheet(lead)),
  ASKED: () => plainChange(lead),
  OUTCOME: () => outcome(lead),
  MOVES: () => moves(lead),
  PROOF: () => proof(epochs),
  UPGRADE: () => upgrade(JSON.parse(text('../evidence/upgrade-502.json'))),
  TERMINAL: () => terminal(text('../evidence/terminal-114.txt')),
  TERMINAL_SHORT: () => terminal(text('../evidence/terminal-114.txt'), /^ {2}(forked|loaded|ran )|slot +1 /),
  RIVER114: () => lastSlide(split114),
  RIVER44: () => show(lead),
  SUBNETS128: subnets128,
  QR: () => text('pitch/qr.svg'),
  RUNTIMES: () => String(new Set(rows.map((r) => r.spec)).size),
  LAST: () => reach(split114),
  EPOCHS_EQUAL: () => String(epochs.filter(same).length),
  EPOCHS_RUN: () => String(epochs.length),
  VALUES: () => `${n(epochs.reduce((sum, r) => sum + r.equal, 0))} values`,
  SUBNETS: () => String(new Set(epochs.map((r) => r.netuid)).size),
  WITH_TX: () => String(epochs.filter((r) => r.verdict !== 'equal').length),
  CHANGES_EQUAL: () => String(changes.filter(same).length),
  CHANGES_RUN: () => String(changes.length),
  CASE: () => ownerCase(shown),
  CASE_SLIDE: () => ownerCase(shown, 5),
  CASE_ROW: () => shown.row,
  CASE_SAME: () => {
    if (shown.sameAsMainnet !== shown.paidSlots)
      throw new Error('the words beside this table say that all are equal')
    return String(shown.paidSlots)
  },
  CASE_CALL: () => n(shown.proof.realChange.call),
  CASE_VALUES: () => `${shown.proof.equal} of ${shown.proof.entries}`,
  SN44_EQUAL: () => String(lead.control.equal),
  SN44_ENTRIES: () => String(lead.control.entries),
  CHANGES_IDLE: () =>
    ['none', 'one', 'two', 'three'][changes.filter((r) => r.verdict === 'made no difference').length]!,
  AT_SUBNET: () => `<strong>Subnet ${lead.netuid}</strong> <span class="name">${lead.subnetName}</span>`,
  AT_EPOCH: () => `epoch <strong>${n(lead.epochBlock)}</strong>`,
  AT_RUNTIME: () => `runtime <strong>v${lead.runtime.spec}</strong>`,
  AT_AGE: () => `<span class="where">state: block ${n(lead.epochBlock)}</span>`,
  BUTTONS: () =>
    [44, 114, 80, 13]
      .map(
        (id) =>
          `<button type="button">${id}<small>${JSON.parse(text(`public/data/${id}/facts.json`)).name}</small></button>`,
      )
      .join(''),
  EPOCH44_PLAIN: () => String(lead.epochBlock),
  SLOT155: () => {
    const { before, after } = lead.slots.find((s) => s.uid === 155)!
    return `${before.toFixed(2)} → ${after.toFixed(2)} alpha`
  },
  EPOCH114: () => n(split114.epochBlock),
  MINERS114: () => {
    const { before, after } = split114.pot.split!.miner!
    return `<span class="pair">${before.toFixed(1)}% → ${after.toFixed(0)}%</span>`
  },
  SPLITS: () => String(JSON.parse(text('../evidence/split-check.json')).summary.scored),
  CLIENTS: () =>
    `${clients.results.filter((r: { ok: boolean }) => r.ok).length} of ${clients.results.length}`,
  VERSION: () => JSON.parse(text('../package.json')).version,
}

export default defineConfig({
  base: '/',
  plugins: [
    {
      name: 'evidence',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) =>
          html.replace(/(?:\/\*)?%([A-Z][A-Z0-9_]+)%(?:\*\/)?/g, (_, key) => {
            const fill = FILL[key]
            if (!fill) throw new Error(`nothing fills %${key}%`)
            return fill()
          }),
      },
    },
  ],
  build: {
    target: 'esnext',
    rollupOptions: {
      input: { main: page('index.html'), proof: page('proof/index.html'), pitch: page('pitch/index.html') },
    },
  },
  worker: { format: 'es' },
})
