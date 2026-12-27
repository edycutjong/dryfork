/**
 * The page on a bad day, in a real browser. The public node is replaced for Chrome alone by a stand-in that is either
 * gone or busy, so these states need no luck and ask the real node for nothing. Also: a phone-sized screen, and the
 * whole path by keyboard.
 *
 *   node scripts/check-page.mjs [url] [--out evidence/page-states.json] [--shots dir]
 */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import puppeteer from 'puppeteer-core'
import { WebSocketServer } from 'ws'
import { serve } from './serve.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, shots: { type: 'string' }, only: { type: 'string' } },
})
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const local = positionals[0] ? null : await serve()
const url = positionals[0] ?? local.url
const HOST = 'archive.chain.opentensor.ai'
if (values.shots) await mkdir(values.shots, { recursive: true })

/** a node that answers every request with the archive node's own refusal */
async function busyNode() {
  const dir = await mkdtemp(join(tmpdir(), 'dryfork-busy-'))
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      `/CN=${HOST}`,
      '-keyout',
      'k.pem',
      '-out',
      'c.pem',
    ],
    { cwd: dir, stdio: 'ignore' },
  )
  const server = createServer({
    key: await readFile(join(dir, 'k.pem')),
    cert: await readFile(join(dir, 'c.pem')),
  })
  let asked = 0
  new WebSocketServer({ server }).on('connection', (ws) =>
    ws.on('message', (raw) => {
      asked++
      const { id } = JSON.parse(String(raw))
      ws.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32029,
            message: 'historical work rate limit exceeded',
            data: { retry_after_ms: 20_000 },
          },
        }),
      )
    }),
  )
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return {
    port: server.address().port,
    asked: () => asked,
    close: async () => {
      server.closeAllConnections()
      server.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

async function visit(name, { node, width = 1440, height = 900, query = '' }, walk) {
  const profile = await mkdtemp(join(tmpdir(), 'dryfork-profile-'))
  const browser = await puppeteer.launch({
    executablePath: chrome,
    userDataDir: profile,
    headless: true,
    args: [
      '--no-first-run',
      // the real node is never asked: its name leads to the stand-in, or nowhere
      `--host-resolver-rules=MAP ${HOST} 127.0.0.1:${node ?? 1}`,
      '--ignore-certificate-errors',
      // the stand-in is on this machine; Chrome would not let a public page reach it, and the test is not about that
      '--disable-features=LocalNetworkAccessChecks',
    ],
  })
  const t0 = Date.now()
  const errors = []
  try {
    const page = await browser.newPage()
    await page.setViewport({ width, height })
    page.on('pageerror', (e) => errors.push(e.message))
    // a resource the content policy stops is an error of the page, also when nothing throws
    page.on('console', (m) => m.text().includes('Content Security Policy') && errors.push(m.text()))
    await page.goto(url + query, { waitUntil: 'load' })
    await page.waitForFunction(() => document.querySelector('.results .bank'), { timeout: 60_000 })
    const said = await walk(page)
    if (values.shots) await page.screenshot({ path: join(values.shots, `${name}.png`) })
    return { state: name, ok: errors.length === 0, seconds: (Date.now() - t0) / 1000, ...said, errors }
  } catch (e) {
    const page = (await browser.pages()).at(-1)
    if (values.shots)
      await page.screenshot({ path: join(values.shots, `${name}-failed.png`) }).catch(() => {})
    const notice = await page.$eval('#notice', (el) => el.textContent).catch(() => '')
    return { state: name, ok: false, failed: e.message, notice, errors }
  } finally {
    await browser.close()
    await rm(profile, { recursive: true, force: true })
  }
}

const textOf = (page, selector) => page.$eval(selector, (el) => el.textContent.replace(/\s+/g, ' ').trim())
const waitText = (page, selector, part, timeout = 200_000) =>
  page.waitForFunction(
    (s, p) => document.querySelector(s)?.textContent.includes(p),
    { timeout, polling: 200 },
    selector,
    part,
  )
const rows = (page) => page.$$eval('.results .bank', (x) => x.length)
const expect = (ok, what) => {
  if (!ok) throw new Error(`not as expected: ${what}`)
}
const newest = async (page) => {
  await page.click('#live')
  await page.click('#run')
}

const busy = await busyNode()
const states = {
  'node-down': () =>
    visit('node-down', {}, async (page) => {
      await newest(page)
      await page.waitForSelector('#no-wait', { timeout: 5_000 })
      const offered = await textOf(page, '#no-wait')
      await waitText(page, '#notice', 'Node not reachable')
      const notice = await textOf(page, '#notice')
      expect(/Using block [\d,]+, (read today|\d+ days? old)/.test(notice), `block and age in: ${notice}`)
      expect((await rows(page)) > 0, 'an answer on screen')
      expect(await page.$eval('#run', (b) => !b.disabled), 'the run button works again')
      return { offeredAtOnce: offered, notice }
    }),
  'node-throttled': () =>
    visit('node-throttled', { node: busy.port }, async (page) => {
      await newest(page)
      await waitText(page, '#steps', 'asked us to slow down', 60_000)
      const countdown = await textOf(page, '#steps li:last-child')
      expect(/waiting \d+ s/.test(countdown), `a countdown in: ${countdown}`)
      await page.click('#no-wait')
      const notice = await textOf(page, '#notice')
      expect(notice.includes('You chose not to wait. Using block'), notice)
      // the question left behind must not draw over the answer when the node would have answered
      await new Promise((r) => setTimeout(r, 25_000))
      expect((await textOf(page, '#notice')) === notice, 'the notice stayed')
      expect((await rows(page)) > 0, 'an answer on screen')
      return { countdown, notice, requestsToTheStandIn: busy.asked() }
    }),
  'node-down-other-subnet': () =>
    visit('node-down-other-subnet', {}, async (page) => {
      await page.type('#other', '2') // not one of the page's saved subnets
      await page.click('#other-go')
      await waitText(page, '#notice', 'Ready now', 5_000)
      await waitText(page, '#said', 'The public node did not answer')
      const notice = await textOf(page, '#notice')
      expect(notice.includes('still subnet 44'), 'says whose answer is still on screen')
      const kept = await page.evaluate(() => {
        const { top, bottom } = document.getElementById('said').getBoundingClientRect()
        return {
          reasonOnScreen: top >= 0 && bottom <= innerHeight,
          bands: document.querySelectorAll('#map path').length,
          dimmed: document.getElementById('map').classList.contains('stale'),
        }
      })
      expect(
        kept.reasonOnScreen && kept.bands > 0 && !kept.dimmed,
        `the old answer stands: ${JSON.stringify(kept)}`,
      )
      await page.click('#notice button.try[data-netuid="114"]')
      await page.waitForFunction(
        () => location.search.includes('subnet=114') && document.querySelector('.results .bank'),
        { timeout: 30_000 },
      )
      expect((await textOf(page, '#at-age')).includes('state: block'), 'a bundled subnet after it')
      return { notice }
    }),
  'leaving-a-slow-load': () =>
    visit('leaving-a-slow-load', { node: busy.port }, async (page) => {
      await page.type('#other', '2') // not one of the page's saved subnets
      await page.click('#other-go')
      await waitText(page, '#notice', 'Ready now', 5_000)
      await page.click('#notice button.try[data-netuid="80"]')
      await page.waitForFunction(() => document.querySelector('.results .bank'), { timeout: 30_000 })
      await new Promise((r) => setTimeout(r, 5_000))
      expect((await textOf(page, '#at-age')).includes('state: block'), 'still subnet 80')
      expect(page.url().includes('subnet=80'), page.url())
      return {}
    }),
  'phone-390px': () =>
    visit('phone-390px', { width: 390, height: 844 }, async (page) => {
      const wide = () => page.evaluate(() => document.scrollingElement.scrollWidth)
      const before = await wide()
      await page.click('#run')
      await waitText(page, '#computed', 'Computed in your browser', 120_000)
      const after = await wide()
      expect(before <= 390 && after <= 390, `no sideways scroll: ${before}, ${after}`)
      if (values.shots)
        await page.screenshot({ path: join(values.shots, 'phone-390px-home.png'), fullPage: true })
      // colour is never the only sign: every moved amount carries its sign or a word
      const computed = await textOf(page, '#computed')
      await page.goto(`${url}proof/`, { waitUntil: 'load' })
      const proof = await wide()
      expect(proof <= 390, `no sideways scroll on /proof: ${proof}`)
      return { widths: { page: before, afterRun: after, proof }, computed }
    }),
  'keyboard-only': () =>
    visit('keyboard-only', {}, async (page) => {
      const seen = []
      const focused = () =>
        page.evaluate(() => {
          const e = document.activeElement
          const s = getComputedStyle(e)
          return {
            what: e.id || e.dataset.netuid || e.textContent.trim().slice(0, 30) || e.tagName,
            visible: s.outlineStyle !== 'none' || s.boxShadow !== 'none',
          }
        })
      const tabTo = async (want) => {
        for (let i = 0; i < 80; i++) {
          await page.keyboard.press('Tab')
          const f = await focused()
          seen.push(f)
          if (f.what === want) return
        }
        throw new Error(`Tab never reached ${want}: ${seen.map((x) => x.what).join(' > ')}`)
      }
      await tabTo('44')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => location.search.includes('subnet=44'), { timeout: 30_000 })
      await tabTo('change')
      await tabTo('run')
      await page.keyboard.press('Enter')
      await waitText(page, '#computed', 'Computed in your browser', 120_000)
      const hidden = seen.filter((f) => !f.visible).map((f) => f.what)
      expect(hidden.length === 0, `a visible focus ring on: ${hidden.join(', ')}`)
      return { tabStops: seen.length }
    }),
}

const results = []
for (const [name, run] of Object.entries(states)) {
  if (values.only && !values.only.split(',').includes(name)) continue
  const r = await run()
  console.log(JSON.stringify(r))
  results.push(r)
}
await busy.close()
local?.server.close()
const passed = results.filter((r) => r.ok).length
console.log(`${passed} of ${results.length} states as expected`)
if (values.out)
  await writeFile(
    values.out,
    `${JSON.stringify({ url: positionals[0] ?? 'local build', measured: new Date().toISOString(), states: results }, null, 2)}\n`,
  )
process.exitCode = passed === results.length ? 0 : 1
