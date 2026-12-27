import {
  amount,
  banks,
  collar,
  command as commandOf,
  escapeText,
  NARROW,
  NOT_IN_AN_EPOCH,
  nextLine,
  outcome,
  plainChange,
  type Report,
  type RiverOptions,
  repeat,
  river,
  type SubnetFacts,
  ss58,
  trust,
  WIDE,
} from '@dryfork/core/view'
import { breakAway, stay } from './break-away.ts'
import type { Answer, Ask } from './protocol.ts'
import { sheet } from './sheet.ts'
import './story.ts'

const BUNDLED = [44, 114, 80, 13, 107, 64, 51, 8, 4, 1]
/** how many of them have a button; the others answer at once when their number is typed */
const BUTTONS = 4
/**
 * The question a subnet opens with, when it is not the first of its list. Subnet 44's was chosen by reading all the answers
 * the page holds: it is one only the owner can send, and nobody can work its answer out by hand.
 */
const LEAD: Record<number, string> = { 44: '--set mechanism_split=32768,32767' }
const DATA = new URL('/data/', location.href)
/**
 * The same folders, read again every night by the repository's own workflow (.github/workflows/nightly.yml). When
 * this does not answer, the page keeps the files it was built with.
 */
const FRESH = new URL('https://raw.githubusercontent.com/edycutjong/dryfork/data/data/')

interface Run {
  text: string
  report?: Report
  error?: { name: string; message: string }
}
interface Reports {
  computedAt: string
  control: { entries: number; equal: number; moved: number; movedEqual: number }
  runs: Run[]
}
interface Subnet {
  netuid: number
  facts: SubnetFacts
  offered: string[]
  /** null for a subnet the page has no file for */
  built: { reports: Reports; block: number; builtAt: string } | null
  /** where the files came from, when not the page's own */
  data?: string
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

let subnet: Subnet
let shown: Report | undefined
let asked = 0
let worker: Worker | undefined
const names = new Map<number, string>()

const n = (x: number) => Number(x).toLocaleString('en-US')
const days = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000))
const ago = (iso: string) => {
  const d = days(iso)
  return d === 0 ? 'today' : d === 1 ? '1 day old' : `${d} days old`
}
const date = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

const json = async <T>(path: string, from: URL = DATA): Promise<T> => {
  const r = await fetch(new URL(path, from))
  if (!r.ok) throw new Error(`${path}: ${r.status}`)
  return r.json()
}

function start(): Worker {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  w.onmessage = (e: MessageEvent<Answer>) => answer(e.data)
  w.onerror = (e) =>
    fail(
      'The engine stopped',
      `${e.message || 'the browser may be out of memory'}. It needs a lot of memory; the command beside the controls does the same in a terminal.`,
    )
  return w
}
const send = (a: Ask) => {
  worker ??= start()
  worker.postMessage(a)
}

// ---- reading a subnet

async function bundledSubnet(netuid: number, from: URL = DATA): Promise<Subnet> {
  const [facts, reports, manifest] = await Promise.all([
    json<SubnetFacts>(`${netuid}/facts.json`, from),
    json<Reports>(`${netuid}/reports.json`, from),
    json<{ block: number; builtAt: string }>(`${netuid}/manifest.json`, from),
  ])
  return {
    ...(from !== DATA && { data: from.href }),
    netuid,
    facts,
    offered: reports.runs.map((r) => r.text),
    built: { reports, block: manifest.block, builtAt: manifest.builtAt },
  }
}

// ---- the controls

/** a change in words, for the list */
function label(text: string, f: SubnetFacts): string {
  const [flag, ...rest] = text.split(/[ =](.*)/s)
  const body = rest.join('').trim()
  if (flag === '--split') {
    const parts = Object.fromEntries(body.split(',').map((p) => p.split('=')))
    const say = (k: string) => (parts[k] === 'rest' ? 'the rest' : `${parts[k]}%`)
    const owner = Number(parts.owner ?? f.split?.owner)
    const given = (k: string, other: string) =>
      parts[k] === 'rest' ? Number((100 - owner - Number(parts[other])).toFixed(1)) : Number(parts[k])
    const [miners, validators] = [given('miner', 'validator'), given('validator', 'miner')]
    return Number.isFinite(miners + validators)
      ? `Miners ${miners}%, validators ${validators}%`
      : `Miners ${say('miner')}, validators ${say('validator')}`
  }
  if (flag === '--silence') return `Validator in slot ${body} goes quiet`
  const [name, value] = body.split('=')
  const words: Record<string, string> = {
    epoch_consensus: `Consensus mode: ${value === 'null' ? 'Null instead of Yuma' : 'Yuma instead of Null'}`,
    activity_cutoff_factor: 'Activity cutoff at its minimum',
    mechanism_split: 'Mechanisms share pay equally',
    yuma3_enabled: `Turn Yuma3 ${value}`,
  }
  return words[name!] ?? `${name} = ${value}`
}

function fillControls() {
  const f = subnet.facts
  names.set(subnet.netuid, f.name)
  for (const b of $('subnets').querySelectorAll('button'))
    b.setAttribute('aria-pressed', String(Number(b.dataset.netuid) === subnet.netuid))
  const select = $<HTMLSelectElement>('change')
  select.replaceChildren(
    ...subnet.offered.map((text) => new Option(label(text, f), text)),
    new Option('Write your own…', 'own'),
  )
  const settings = $<HTMLSelectElement>('setting')
  settings.replaceChildren(
    ...f.settings.map((s) => {
      const o = new Option(
        `${s.name}${s.moves === 'validators only' ? ' (moves validators only)' : ''}${s.sender === 'root' ? ' (only root can)' : ''}`,
        s.name,
      )
      return o
    }),
    ...Object.entries(NOT_IN_AN_EPOCH).map(([name]) =>
      Object.assign(new Option(`${name} (does not act in an epoch)`, name), { disabled: true }),
    ),
  )
  $<HTMLSelectElement>('validator').replaceChildren(
    ...f.validators.map((v) => new Option(`slot ${v.uid}, ${v.stakePercent}% of the stake`, String(v.uid))),
  )
  $<HTMLInputElement>('split-owner').value = String(f.split?.owner ?? 18)
  $<HTMLInputElement>('split-validator').value = String(f.split?.validator ?? 41)
  hint()
  command()
}

function hint() {
  const s = subnet.facts.settings.find((x) => x.name === $<HTMLSelectElement>('setting').value)
  $<HTMLInputElement>('value').placeholder = s?.value ?? ''
  $('hint').textContent = s ? `Takes ${s.accepts}. Now: ${s.value ?? 'not set'}.` : ''
}

/** the change the form holds, as the same text the command line takes */
function changeText(): string {
  const chosen = $<HTMLSelectElement>('change').value
  if (chosen !== 'own') return chosen
  const kind = $<HTMLSelectElement>('kind').value
  const v = (id: string) => $<HTMLInputElement>(id).value.trim()
  if (kind === 'split')
    return `--split owner=${v('split-owner')},validator=${v('split-validator')},miner=rest`
  if (kind === 'set') return `--set ${v('setting')}=${v('value') || $<HTMLInputElement>('value').placeholder}`
  if (kind === 'silence') return `--silence ${v('validator')}`
  return `--stake ${v('slot')}=${v('tao')}`
}

function command() {
  $('cli-netuid').textContent = String(subnet.netuid)
  $('cli-change').textContent = changeText()
}

function showKind() {
  $('own').hidden = $<HTMLSelectElement>('change').value !== 'own'
  const kind = $<HTMLSelectElement>('kind').value
  for (const el of $('own').querySelectorAll<HTMLElement>('[data-kind]')) el.hidden = el.dataset.kind !== kind
  command()
}

// ---- what is on screen

const narrow = matchMedia('(max-width: 699px)')
const wide = matchMedia('(min-width: 1200px)')
/** the first screen's river, by the room there is: round the words, or under them */
const drawRiver = (r: Report, options: RiverOptions = {}) => {
  $('map').classList.remove('blank', 'before-script')
  $('map').innerHTML = wide.matches
    ? sheet(r, options)
    : river(r, { ...options, shape: narrow.matches ? NARROW : WIDE })
}
/** another subnet's river does not belong to the question any more; the land under it stays */
const noRiver = () => $('map').classList.add('blank')

function draw(read: Report, computed: string, stateOf?: string) {
  // "you can send this now" was true when the state was read, not necessarily when somebody reads it
  const report =
    stateOf && read.send
      ? {
          ...read,
          send: {
            ...read.send,
            // a day later the owner's wait and the freeze window may say something else
            text:
              Date.now() - Date.parse(stateOf) < 86_400_000
                ? `As of ${date(stateOf)}, when the page's state was read: ${read.send.text}`
                : `The page's state was read on ${date(stateOf)}, so it cannot say when mainnet takes this change. Tick "Use the newest epoch" and run it again: that asks the chain.`,
          },
        }
      : read
  shown = report
  laid = false
  $('overlay').setAttribute('aria-pressed', 'false')
  const head = document.createElement('div')
  head.innerHTML = collar(report)
  $('at-subnet').innerHTML = head.querySelector('span:nth-of-type(2)')!.innerHTML
  $('at-epoch').innerHTML = `epoch <strong>${n(report.epochBlock)}</strong>`
  $('at-runtime').innerHTML = `runtime <strong>v${Number(report.runtime.spec)}</strong>`
  $('outcome').innerHTML = outcome(report)
  $('asked').textContent = plainChange(report)
  $('plain').textContent = readable(report.notForecast)
  $('computed').innerHTML = computed
  drawRiver(report)
  $('results').innerHTML = banks(report) + trust(report)
  $('next').innerHTML = nextLine(report)
  $('closing').innerHTML = repeat(report)
  document.title = `SN${report.netuid}: ${$('outcome').textContent} · Dryfork`
  $('find').hidden = !report.slots.length
  showSlot()
}

// ---- one slot: a miner or validator who opens a shared link looks for their own

/** the slot asked for, by number or by hotkey, kept when another change is tried */
let mine = ''
function showSlot(jump = false) {
  const said = $('found')
  said.textContent = ''
  if (!mine || !shown) return
  const r = shown
  const byKey = mine.startsWith('5') && !/^\d+$/.test(mine) // 5 and 50 to 59 are slots, not keys
  const row = [...$('results').querySelectorAll<HTMLDetailsElement>('details.slot')].find(
    (d) => (byKey ? d.dataset.hotkey : d.dataset.uid) === mine,
  )
  const slot = r.slots.find((x) => (byKey ? ss58(x.hotkey) === mine : String(x.uid) === mine))
  if (!byKey && !(/^\d+$/.test(mine) && Number(mine) < r.slotCount)) {
    said.textContent = `Subnet ${r.netuid} has slots 0 to ${r.slotCount - 1}.`
    return
  }
  if (!slot) {
    said.textContent = byKey
      ? `No slot that is paid in this epoch has this hotkey.`
      : `Slot ${mine} is paid nothing in this epoch, with or without the change.`
    return
  }
  const pays = `${amount(slot.before)} → ${amount(slot.after)} alpha`
  said.innerHTML = slot.moved
    ? `Slot ${Number(slot.uid)}: <strong class="${slot.after < slot.before ? 'loses' : 'gains'}">${pays}</strong>`
    : `Slot ${Number(slot.uid)}: ${pays}. This change does not move it by 1%.`
  if (!row) return
  for (let up = row.parentElement; up; up = up.parentElement)
    if (up instanceof HTMLDetailsElement) up.open = true
  row.open = true
  row.classList.add('mine')
  if (jump) row.scrollIntoView({ block: 'center', behavior: 'instant' })
}
$('find').addEventListener('submit', (e) => {
  e.preventDefault()
  for (const d of $('results').querySelectorAll('.mine')) d.classList.remove('mine')
  mine = $<HTMLInputElement>('who').value.trim()
  showSlot(true)
  const q = new URLSearchParams(location.search)
  if (mine && $('found').textContent) q.set('slot', mine)
  else q.delete('slot')
  history.replaceState(null, '', `?${q}`)
})

/** a change the chain refuses, or one with nothing to measure, is an answer too */
function drawRefusal(text: string, error: { name: string; message: string }) {
  notice(
    `<strong>${error.name === 'ChainRefused' ? 'The chain refuses this change.' : 'There is nothing to measure here.'}</strong> ${escapeText(error.message)} Next: ${error.name === 'ChainRefused' ? 'choose another value or another change' : 'choose a change that acts in an epoch'}, or try one that does. ${ready()}`,
    true,
  )
  say(
    error.name === 'ChainRefused'
      ? '<strong>The chain refuses this change.</strong> Its reason is below.'
      : '<strong>This change cannot be measured in one epoch.</strong> The reason is below.',
    true,
  )
  $('outcome').textContent =
    error.name === 'ChainRefused'
      ? 'The chain refuses this change.'
      : 'This change cannot be measured in one epoch.'
  $('plain').textContent = text
  $('computed').textContent = ''
  for (const id of ['asked', 'results', 'closing', 'next']) $(id).innerHTML = ''
  noRiver()
}

/** the question to open with: the lead if this file still has winners and losers for it, else the first of the list */
const opening = (s: Subnet) => {
  const lead = LEAD[s.netuid]
  const run = s.built?.reports.runs.find((r) => r.text === lead)
  return run?.report?.slots.some((x) => x.moved) ? run.text : s.offered[0]!
}

/** an example that shows winners and losers, so that an empty answer is never the end */
const ready = () =>
  `<button type="button" class="try" data-netuid="44">See winners and losers on subnet 44</button>`
/** the subnets that need no node at all, as buttons */
const readyNow = () =>
  BUNDLED.map((x) => `<button type="button" class="try" data-netuid="${x}">Subnet ${x}</button>`).join(' ')

function notice(html: string, bad = false) {
  const el = $('notice')
  el.innerHTML = html
  el.hidden = !html
  el.classList.toggle('bad', bad)
  // a reason at the button belongs to the question before
  if (!bad && !pending && !loading) say('')
}

/**
 * One line at the button, in the first screen: what is being done and for how long, or why it did not work. The
 * long version stands below the map, where a visitor who has just pressed the button is not looking.
 */
let clock = 0
function say(html: string, bad = false) {
  clearInterval(clock)
  const el = $('said')
  // the steps below are announced already; only a failure is read out from here
  el.setAttribute('aria-live', bad ? 'assertive' : 'off')
  el.hidden = !html
  el.classList.toggle('bad', bad)
  el.innerHTML = html
  // while it runs, the line takes the place of the small print, so that nothing on the page moves
  $('fine').hidden = !!html && !bad
  // on a phone the line can fall just under the screen
  if (bad) el.scrollIntoView({ block: 'nearest', behavior: 'instant' })
}
function sayRunning(what: string) {
  say(
    `<span><strong>${escapeText(what)}</strong> <span class="clock">0 s</span></span><span id="said-step"></span>`,
  )
  const since = Date.now()
  clock = window.setInterval(() => {
    $('said').querySelector('.clock')!.textContent = `${Math.round((Date.now() - since) / 1000)} s`
  }, 1000)
}

const snapshotNote = () => {
  const b = subnet.built
  if (!b) return ''
  const age = ago(b.builtAt)
  return `block ${n(b.block)}, ${age === 'today' ? 'read today' : age}`
}

function showAge() {
  const [where, read] = snapshotNote().split(/(?<=\d), /)
  $('at-age').innerHTML = subnet.built
    ? `<span class="where">state: ${where}, </span>${read}`
    : 'state: read from the public node'
}

/** stop what the engine is doing: a late answer must never be drawn over a newer question */
function cancel() {
  if (!pending && !loading) return
  worker?.terminate()
  worker = undefined
  pending = undefined
  loading = 0
  busy(false)
}

/**
 * The node is down, or the visitor would rather not wait for it: the answer built into the page, with its age. When
 * the page has none for this change it shows another one and says which, never an invented one.
 */
function fallBack(change: string, lead: string, failed = true) {
  const runs = subnet.built!.reports.runs
  const asked = runs.some((r) => r.text === change)
  const shown = asked ? change : opening(subnet)
  $<HTMLInputElement>('live').checked = false
  const select = $<HTMLSelectElement>('change')
  select.value = shown
  showKind()
  showBuilt(shown)
  remember(shown, false)
  const other = asked
    ? ''
    : ` The page has no answer ready for <code>${escapeText(change)}</code>, so this is <code>${escapeText(shown)}</code>.`
  notice(`<strong>${lead}</strong> Using ${snapshotNote()}.${other}`, failed)
  if (failed) say(`<strong>${lead}</strong> Showing the answer the page came with.`, true)
}

/** the answer computed when the page was built, if there is one for this change */
function showBuilt(text: string): boolean {
  const run = subnet.built?.reports.runs.find((r) => r.text === text)
  if (!run) return false
  notice('')
  if (run.error) drawRefusal(text, run.error)
  else {
    draw(
      run.report!,
      `Computed when this page was built, ${date(subnet.built!.reports.computedAt)}. Press <strong>Run the epoch</strong> and your browser computes it again.`,
      subnet.built!.builtAt,
    )
    if (!run.report!.slots.some((s) => s.moved)) notice(`Want to see winners and losers? ${ready()}`)
  }
  return true
}

// ---- running

let pending:
  | { id: number; netuid: number; change: string; live: boolean; compare?: Report; steps: number }
  | undefined
let timer = 0

function busy(on: boolean) {
  $<HTMLButtonElement>('run').disabled = on
  $<HTMLButtonElement>('run').textContent = on ? 'Running…' : 'Run the epoch'
  clearInterval(timer)
  if (on) return
  say('')
  // however a run ends, the last answer stands again until another one is drawn over it
  $('steps').hidden = true
  const map = $('map')
  if (map.classList.contains('checking') && shown) drawRiver(shown)
  map.classList.remove('checking', 'checked')
  outcomeOf(false)
  for (const el of [map, $('results'), $('closing')]) el.classList.remove('stale')
}

/** while it runs, the place of the answer says what is being run; the room it takes stays the same */
function outcomeOf(asking: boolean) {
  const box = $('outcome').parentElement!
  box.style.minHeight = asking ? `${box.offsetHeight}px` : ''
  box.classList.toggle('asking', asking)
  $('now').hidden = !asking
  // the question is about the change, and the first run has none: until the change is named, this says what is run
  if (asking) $('asked').textContent = firstRun()
  else if (shown) $('asked').textContent = plainChange(shown)
}

const firstRun = () => {
  const epoch = pending?.live ? null : subnet.built?.block
  return `Subnet ${subnet.netuid}\u2019s ${epoch ? `epoch at block ${n(epoch)}` : 'last epoch'}, run again on a fork of mainnet:`
}

/**
 * The unchanged fork lies on mainnet's own course, and each slot turns into mainnet's water when the comparison is
 * there. Only when the river on the page is the epoch being run: the newest one from the node has other water.
 */
function drawCheck(of: Report) {
  drawRiver(of, { checking: true })
  $('map').style.setProperty('--grow', '4%')
  $('map').classList.add('checking')
}

function checked({ id, entries, equal }: { id: number; entries: number; equal: number }) {
  if (pending?.id !== id) return
  // which values: core/src/results.ts, RESULT_SET. Events and the block's own bookkeeping are not among them
  $('asked').textContent =
    `What the epoch decided for subnet ${subnet.netuid} (pay, scores, weights, bonds), value by value:`
  $('now').textContent = `${n(equal)} of ${n(entries)} values equal mainnet’s.`
  $('map').style.setProperty('--grow', '100%')
  $('map').classList.toggle('checked', equal === entries)
  // the changed epoch is running already; this only leaves time to read the line above, on the clock of the threads
  $('now')
    .animate(null, 1900)
    .finished.then(() => {
      if (pending?.id !== id) return
      const picked = $<HTMLSelectElement>('change').selectedOptions[0]
      const named = picked && picked.value !== 'own' && picked.value === pending.change ? picked.text : ''
      if (pending.compare) $('asked').textContent = plainChange(pending.compare)
      // the change is the one thing to read now: the list has said what it had to say
      $('steps').hidden = true
      $('now').innerHTML =
        `Now, one change${named ? `: <span class="named">${escapeText(named)}</span>` : ''}.`
    })
}

/** block numbers and counts as everywhere on the page; a setting's value stays as the chain takes it */
const readable = (text: string) => text.replace(/(?<=block |epoch |loaded )\d{5,}/gi, (x) => n(Number(x)))

function clearSteps() {
  $('steps').replaceChildren()
  $<HTMLOListElement>('steps').start = 1
}

function step(said: string, waiting?: number) {
  const text = readable(said)
  const short = document.getElementById('said-step')
  if (short) short.textContent = text
  const ol = $<HTMLOListElement>('steps')
  ol.hidden = false
  const li = document.createElement('li')
  li.textContent = text
  if (waiting && ol.lastElementChild?.textContent?.startsWith(text)) ol.lastElementChild.remove()
  ol.append(li)
  if (waiting) {
    let left = waiting
    clearInterval(timer)
    li.textContent = `${text}: waiting ${left} s`
    timer = window.setInterval(() => {
      const short = document.getElementById('said-step')
      if (short) short.textContent = `${text}: waiting ${Math.max(0, left - 1)} s`
      li.textContent = `${text}: waiting ${Math.max(0, --left)} s`
      if (left <= 0) clearInterval(timer)
    }, 1000)
  }
  if (pending) {
    pending.steps++
    $('map').style.setProperty('--grow', `${Math.min(96, pending.steps * 14)}%`)
  }
  while (ol.children.length > 3) {
    ol.firstElementChild!.remove()
    ol.start++
  }
}

function run(push = true) {
  const change = changeText()
  const live = $<HTMLInputElement>('live').checked || !subnet.built
  notice('')
  const compare = !live ? subnet.built?.reports.runs.find((r) => r.text === change)?.report : undefined
  pending = { id: ++asked, netuid: subnet.netuid, change, live, steps: 0, ...(compare && { compare }) }
  clearSteps()
  busy(true)
  outcomeOf(true)
  sayRunning(`Running subnet ${subnet.netuid}`)
  step(live ? 'reading from the public node' : 'starting the engine in your browser')
  const epoch = compare ?? shown
  const onThePage = !live && epoch?.netuid === subnet.netuid && epoch.epochBlock === subnet.built?.block
  $('now').textContent = 'First, nothing is changed.'
  if (onThePage) drawCheck(epoch)
  else $('map').classList.add('stale')
  for (const el of [$('results'), $('closing')]) el.classList.add('stale')
  send({
    type: 'run',
    id: pending.id,
    netuid: subnet.netuid,
    change,
    live,
    ...(subnet.data && { data: subnet.data }),
  })
  // the public node may be slow, busy or down: the page's own answer is one press away, from the first second
  if (live && subnet.built)
    notice(
      `Reading the public node can take several minutes. <button type="button" class="try" id="no-wait">Do not wait: show the ready answer (${snapshotNote()})</button>`,
    )
  if (push) remember(change, live)
}

const same = (a: Report, b: Report) =>
  JSON.stringify({ ...a, timing: 0, send: 0, next: 0 }) ===
  JSON.stringify({ ...b, timing: 0, send: 0, next: 0 })

function fail(what: string, why: string) {
  busy(false)
  notice(`<strong>${escapeText(what)}.</strong> ${escapeText(why)}`, true)
  say(`<strong>${escapeText(what)}.</strong> ${escapeText(why)}`, true)
}

function answer(a: Answer) {
  if (a.type === 'step') {
    if (pending?.id === a.id || loading === a.id) step(a.text, a.waiting)
    return
  }
  if (a.type === 'checked') return checked(a)
  if (a.type === 'loaded') {
    if (loading !== a.id) return
    loading = 0
    busy(false)
    subnet = { netuid: a.facts.netuid, facts: a.facts, offered: a.offered, built: null }
    fillControls()
    showAge()
    if (asking) wish(asking)
    asking = undefined
    showKind()
    run()
    return
  }
  if (loading === a.id && a.type === 'failed') {
    loading = 0
    busy(false)
    // the answer from before was only dimmed, and stands again
    $('asked').innerHTML = askedBefore
    const said =
      a.name === 'NodeUnavailable'
        ? '<strong>The public node did not answer.</strong> Try again in a few minutes.'
        : /^there is no subnet/.test(a.message)
          ? `<strong>${escapeText(readable(a.message[0]!.toUpperCase() + a.message.slice(1)))}.</strong> Dryfork reads mainnet, not the test network.`
          : `<strong>That subnet could not be read.</strong> ${escapeText(a.message)}`
    notice(`Below is still subnet ${subnet.netuid}. Ready now: ${readyNow()}`, true)
    say(said, true)
    return
  }
  if (!pending || pending.id !== a.id) return
  const p = pending
  if (a.type === 'failed') {
    pending = undefined
    if (a.name === 'ChainRefused' || a.name === 'NothingToMeasure') {
      busy(false)
      return drawRefusal(p.change, a)
    }
    if (a.name === 'NodeUnavailable' || a.name === 'NoBlock') {
      busy(false)
      if (subnet.built) return fallBack(p.change, 'Node not reachable.')
      return notice(
        `<strong>Node not reachable.</strong> ${escapeText(a.message)} Ready now: ${readyNow()}`,
        true,
      )
    }
    return a.name === 'Usage'
      ? fail('Check the change', `${a.message}. Next: correct the line and press Run the epoch.`)
      : fail(
          'It did not finish',
          `${a.message}. Press Run the epoch again; the command beside the controls does the same in a terminal.`,
        )
  }
  pending = undefined
  const wasTheSame = $('map').classList.contains('checked')
  busy(false)
  const where =
    a.from === 'snapshot'
      ? 'with no other request' // the age of the file stands at the top of the page
      : a.from === 'node'
        ? `from the public node, block ${n(a.report.epochBlock)}`
        : `from the page's state and the public node`
  const agrees = p.compare && same(p.compare, a.report) ? ' Same numbers as when the page was built.' : ''
  const disagrees =
    p.compare && !agrees ? ' <strong>These numbers differ from the ones built into the page.</strong>' : ''
  notice('')
  draw(
    a.report,
    `<strong>Computed in your browser in ${a.seconds.toFixed(1)} s</strong>, ${where}.${agrees}${disagrees}`,
    a.from === 'snapshot' ? subnet.built?.builtAt : undefined,
  )
  if (wasTheSame) breakAway($('map'))
  if (!a.report.slots.some((s) => s.moved)) notice(`Want to see winners and losers? ${ready()}`)
}

// ---- moving about

let loading = 0
/** the question over the answer that stands while another subnet is read */
let askedBefore = ''
function load(netuid: number) {
  if (!Number.isInteger(netuid) || netuid < 1 || netuid > 1023) {
    if (pending || loading) return
    return say('A subnet number is a whole number, for example 1.', true)
  }
  if (BUNDLED.includes(netuid)) return choose(netuid)
  cancel()
  asking = undefined
  notice('')
  loading = ++asked
  clearSteps()
  busy(true)
  askedBefore = $('asked').innerHTML
  outcomeOf(true)
  $('now').textContent = `Reading subnet ${netuid} from the chain…`
  $('asked').textContent =
    'No file came with the page for this one, so your browser reads it from the public archive node. This can take several minutes.'
  notice(`Do not want to wait? Ready now: ${readyNow()}`)
  sayRunning(`Reading subnet ${netuid} from the chain`)
  // the answer that stands is about another subnet: dimmed until the new one is there, and kept if it never comes
  for (const el of [$('map'), $('results'), $('closing')]) el.classList.add('stale')
  send({ type: 'load', id: loading, netuid })
}

/** what the nightly job read, per subnet; empty when there is none, or it does not answer soon */
const nightly: Promise<Record<string, { builtAt: string }>> = fetch(new URL('index.json', FRESH), {
  signal: AbortSignal.timeout(2500),
})
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}))
/** set once the visitor has chosen or asked something: the page no longer changes under them */
let touched = false
for (const kind of ['pointerdown', 'keydown'])
  addEventListener(kind, () => (touched = true), { capture: true, once: true })

/** show the nightly file in place of the page's own when it is newer and the visitor has not started */
async function freshen(netuid: number, change: string) {
  const there = (await nightly)[netuid]
  if (linked === subnet.built?.block) return
  if (!there || !subnet.built || subnet.netuid !== netuid || there.builtAt <= subnet.built.builtAt) return
  if (touched || pending || loading) return
  const read = await bundledSubnet(netuid, FRESH).catch(() => null)
  if (!read || touched || subnet.netuid !== netuid) return
  subnet = read
  fillControls()
  showAge()
  if (read.offered.includes(change)) {
    $<HTMLSelectElement>('change').value = change
    showKind()
    showBuilt(change)
  }
}

/** the epoch a link was made on */
let linked: number | undefined
/** the page holds one epoch of each subnet, and an older link may name another */
function tellEpoch() {
  if (!linked || !shown || shown.epochBlock === linked) return
  notice(
    `This link was made on epoch ${n(linked)}. The page now holds epoch ${n(shown.epochBlock)}, so the numbers can differ. For the epoch of the link: <code>${escapeText(commandOf({ ...shown, epochBlock: linked }))}</code>`,
  )
}

/** the change a link brought for a subnet that is still being read from the node */
let asking: string | undefined
/** put a change into the form: one from the list, or the visitor's own */
function wish(change: string) {
  const listed = subnet.offered.includes(change)
  $<HTMLSelectElement>('change').value = listed ? change : 'own'
  if (!listed) fillOwn(change)
}

async function choose(netuid: number, change?: string) {
  cancel()
  try {
    const there = (await Promise.race([nightly, new Promise<undefined>((r) => setTimeout(r, 300))]))?.[netuid]
    subnet = await bundledSubnet(netuid)
    // a link that names this epoch keeps it, also when a newer one is there
    const named = linked === subnet.built!.block
    if (there && !named && there.builtAt > subnet.built!.builtAt)
      subnet = await bundledSubnet(netuid, FRESH).catch(() => subnet)
  } catch (e) {
    return notice(
      `Could not load subnet ${netuid}: ${escapeText((e as Error).message)}. Reload the page.`,
      true,
    )
  }
  $<HTMLInputElement>('live').checked = false
  fillControls()
  showAge()
  const select = $<HTMLSelectElement>('change')
  const wanted = change ?? opening(subnet)
  wish(wanted)
  showKind()
  if (!showBuilt(wanted)) run(false)
  remember(wanted, false)
  void freshen(netuid, wanted)
}

/** the form, filled from a change somebody shared in the address */
function fillOwn(text: string) {
  const m = /^--(split|set|silence|stake)[ =](.*)$/.exec(text)
  if (!m) return
  const [, kind, body] = m
  $<HTMLSelectElement>('kind').value = kind!
  if (kind === 'split') {
    const parts = Object.fromEntries(body!.split(',').map((p) => p.split('=')))
    $<HTMLInputElement>('split-owner').value = parts.owner ?? ''
    $<HTMLInputElement>('split-validator').value = parts.validator ?? ''
  } else if (kind === 'set') {
    const [name, value] = body!.split('=')
    $<HTMLSelectElement>('setting').value = name!
    $<HTMLInputElement>('value').value = value ?? ''
    hint()
  } else if (kind === 'silence') $<HTMLSelectElement>('validator').value = body!
  else {
    const [slot, tao] = body!.split('=')
    $<HTMLInputElement>('slot').value = slot ?? ''
    $<HTMLInputElement>('tao').value = tao ?? ''
  }
  showKind()
}

function remember(change: string, live: boolean) {
  const q = new URLSearchParams({
    subnet: String(subnet.netuid),
    change: change.replace(/^--/, ''),
    // whoever opens the link should read the same epoch, or be told that it is another one
    ...(live ? { newest: '1' } : subnet.built && { block: String(subnet.built.block) }),
    ...(mine && { slot: mine }),
  })
  history.replaceState(null, '', `?${q}`)
}

const subnets = $('subnets')
async function buildButtons() {
  const found = await Promise.allSettled(
    BUNDLED.slice(0, BUTTONS).map((x) =>
      json<SubnetFacts>(`${x}/facts.json`).then((f) => [x, f.name] as const),
    ),
  )
  const all = found.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  subnets.replaceChildren(
    ...all.map(([netuid, name]) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.dataset.netuid = String(netuid)
      b.innerHTML = `${netuid}<small>${escapeText(name || `subnet ${netuid}`)}</small>`
      b.title = `Subnet ${netuid} ${name}`
      b.addEventListener('click', () => choose(netuid))
      return b
    }),
  )
}

/** on a phone the river moves next to the answer: go there, or a press looks like nothing happened */
const showAnswer = () => {
  $('map').parentElement!.classList.add('asked')
  if (narrow.matches) $('map').scrollIntoView({ block: 'start', behavior: 'instant' })
}

$('ask').addEventListener('submit', (e) => {
  e.preventDefault()
  if (pending || loading) return
  run()
  showAnswer()
})
$('change').addEventListener('change', () => {
  showKind()
  const text = changeText()
  if ($<HTMLSelectElement>('change').value !== 'own' && !$<HTMLInputElement>('live').checked) {
    if (showBuilt(text)) remember(text, false)
  }
})
for (const id of ['kind', 'setting', 'validator', 'split-owner', 'split-validator', 'value', 'slot', 'tao'])
  $(id).addEventListener('input', () => {
    if (id === 'setting') hint()
    showKind()
  })
$('other-go').addEventListener('click', () => load(Number($<HTMLInputElement>('other').value)))
$('other').addEventListener('keydown', (e) => {
  if ((e as KeyboardEvent).key !== 'Enter') return
  e.preventDefault()
  load(Number($<HTMLInputElement>('other').value))
})
document.addEventListener('click', (e) => {
  const t = (e.target as Element).closest<HTMLButtonElement>('button.try')
  if (!t) return
  if (t.id === 'no-wait') {
    const change = pending!.change
    cancel()
    return fallBack(change, 'You chose not to wait.', false)
  }
  choose(Number(t.dataset.netuid), t.dataset.change)
})

// the blink: the fork's threads lie over mainnet's course; what stands still is the same, what jumps has moved
/** set by the button: the two stay laid over each other until it is pressed again */
let laid = false
function blink(held: boolean) {
  if ($('map').classList.contains('checking')) return
  stay()
  const on = held || laid
  for (const p of document.querySelectorAll<SVGPathElement>('.river .dry [data-on-main]'))
    p.setAttribute('d', (on ? p.dataset.onMain : p.dataset.own)!)
  for (const g of document.querySelectorAll('.river .course.main, .river .on-the-fork'))
    g.toggleAttribute('hidden', on)
}
const typing = (e: KeyboardEvent) => (e.target as Element).matches('input, select, textarea')
document.addEventListener('keydown', (e) => {
  if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === 'b' || e.key === 'B') blink(true)
  if (e.key === '/') {
    e.preventDefault()
    $<HTMLInputElement>('other').focus()
  }
  if (e.key === 'Enter' && !(e.target as Element).matches('button, summary, a') && !pending && !loading) run()
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const rows = [...document.querySelectorAll<HTMLElement>('.slot > summary')]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    e.preventDefault()
    rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]!.focus()
  }
})
document.addEventListener('keyup', (e) => {
  if (e.key === 'b' || e.key === 'B') blink(false)
})
$('overlay').addEventListener('click', () => {
  laid = !laid
  $('overlay').setAttribute('aria-pressed', String(laid))
  blink(false)
})
$('copy').addEventListener('click', async () => {
  const b = $('copy')
  try {
    await navigator.clipboard.writeText($('cli').textContent ?? '')
    b.textContent = 'Copied'
  } catch {
    b.textContent = 'Select the text to copy it'
  }
  setTimeout(() => (b.textContent = 'Copy the command'), 2000)
})
$('map').addEventListener('pointerdown', () => blink(true))
for (const ev of ['pointerup', 'pointerleave', 'pointercancel'] as const)
  $('map').addEventListener(ev, () => blink(false))

// a row and its thread light up together
function hot(uid: string | undefined) {
  for (const el of document.querySelectorAll('.hot')) el.classList.remove('hot')
  if (uid === undefined) return
  for (const el of document.querySelectorAll(`[data-uid="${CSS.escape(uid)}"]`)) el.classList.add('hot')
}
for (const [ev, on] of [
  ['pointerover', true],
  ['focusin', true],
  ['pointerout', false],
  ['focusout', false],
] as const)
  document.addEventListener(ev, (e) => {
    const el = (e.target as Element).closest?.<HTMLElement>('.slot, .river [data-uid]')
    if (el) hot(on ? el.getAttribute('data-uid')! : undefined)
  })
document.addEventListener('click', (e) => {
  const thread = (e.target as Element).closest?.('.river [data-uid]')
  const row =
    thread &&
    document.querySelector<HTMLDetailsElement>(
      `details.slot[data-uid="${CSS.escape(thread.getAttribute('data-uid')!)}"]`,
    )
  if (row) {
    row.closest('details.more')?.setAttribute('open', '')
    row.open = true
    row.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }
})
for (const width of [narrow, wide])
  width.addEventListener('change', () => {
    if (shown) drawRiver(shown, { checking: $('map').classList.contains('checking') })
  })

const q = new URLSearchParams(location.search)
const first = Number(q.get('subnet')) || BUNDLED[0]!
const change = q.get('change') ? `--${q.get('change')}` : undefined
linked = Number(q.get('block')) || undefined
mine = /^(\d{1,4}|5[1-9A-HJ-NP-Za-km-z]{47})$/.exec(q.get('slot') ?? '')?.[0] ?? ''
$<HTMLInputElement>('who').value = mine
buildButtons()
  .then(async () => {
    if (BUNDLED.includes(first)) {
      await choose(first, change)
      tellEpoch()
      // the ready answer comes first; pressing Run then asks for the newest epoch, as the one who sent the link did
      $<HTMLInputElement>('live').checked = q.get('newest') === '1'
    } else {
      const shared = location.search
      await choose(BUNDLED[0]!)
      load(first)
      asking = change
      // the address keeps the question it came with while that subnet is read
      history.replaceState(null, '', shared)
    }
  })
  .catch((e) =>
    notice(`The page's data did not load: ${escapeText((e as Error).message)}. Reload the page.`, true),
  )
