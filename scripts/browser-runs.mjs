/**
 * The no-install path, as a judge would walk it, from a new browser profile each time: open the page, wait for the
 * subnet, press Run, and read what the browser computed itself.
 *
 *   node scripts/browser-runs.mjs [url] [--runs 5] [--out evidence/browser-runs.json] [--shot file.png]
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import puppeteer from 'puppeteer-core'
import { serve } from './serve.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: 'string', default: '5' },
    out: { type: 'string' },
    shot: { type: 'string' },
    query: { type: 'string', default: '' },
  },
})
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const local = positionals[0] ? null : await serve()
const url = (positionals[0] ?? local.url) + values.query

const runs = []
for (let i = 0; i < Number(values.runs); i++) {
  const profile = await mkdtemp(join(tmpdir(), 'dryfork-profile-'))
  const browser = await puppeteer.launch({
    executablePath: chrome,
    userDataDir: profile,
    headless: true,
    args: ['--no-first-run'],
  })
  const problems = []
  const hosts = new Set()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
    page.on('pageerror', (e) => problems.push(e.message))
    page.on(
      'request',
      (r) => !r.url().startsWith('data:') && !r.url().startsWith('blob:') && hosts.add(new URL(r.url()).host),
    )
    const t0 = Date.now()
    await page.goto(url, { waitUntil: 'load' })
    await page.waitForFunction(() => document.querySelector('.results .bank'), { timeout: 60_000 })
    const shownAt = (Date.now() - t0) / 1000
    const t1 = Date.now()
    await page.click('#run')
    await page.waitForFunction(
      () =>
        document.querySelector('#computed strong')?.textContent.startsWith('Computed in your browser') ||
        document.querySelector('.notice.bad:not([hidden])'),
      { timeout: 240_000, polling: 250 },
    )
    const seconds = (Date.now() - t1) / 1000
    const said = await page.evaluate(() => ({
      outcome: document.querySelector('#outcome').textContent,
      computed: document.querySelector('#computed').textContent,
      check: document.querySelector('.trust .check')?.textContent,
      age: document.querySelector('#at-age').textContent,
      notice: document.querySelector('.notice.bad:not([hidden])')?.textContent ?? null,
    }))
    await new Promise((r) => setTimeout(r, 2000))
    if (values.shot && i === 0) await page.screenshot({ path: values.shot, fullPage: true })
    const ok =
      said.computed.startsWith('Computed in your browser') &&
      !said.notice &&
      !said.computed.includes('differ')
    runs.push({
      ok,
      secondsToFirstAnswer: shownAt,
      secondsToRun: seconds,
      ...said,
      problems,
      hosts: [...hosts],
    })
    console.log(
      `run ${i + 1}: ${ok ? 'ok' : 'FAILED'}, shown after ${shownAt.toFixed(1)} s, computed in the tab after ${seconds.toFixed(1)} s${problems.length ? `, ${problems.length} console errors: ${problems[0]}` : ''}`,
    )
  } catch (e) {
    runs.push({ ok: false, error: e.message, problems, hosts: [...hosts] })
    console.log(`run ${i + 1}: FAILED, ${e.message}; ${problems.slice(0, 3).join(' | ')}`)
  } finally {
    await browser.close()
    await rm(profile, { recursive: true, force: true })
  }
}
const version = await puppeteer.launch({ executablePath: chrome, headless: true }).then(async (b) => {
  const v = await b.version()
  await b.close()
  return v
})
const result = {
  url: positionals[0] ?? 'local build',
  at: new Date().toISOString(),
  browser: version,
  passed: runs.filter((r) => r.ok).length,
  of: runs.length,
  runs,
}
if (values.out) await writeFile(values.out, `${JSON.stringify(result, null, 2)}\n`)
console.log(`${result.passed} of ${result.of} passed`)
local?.server.close()
process.exit(result.passed === result.of ? 0 : 1)
