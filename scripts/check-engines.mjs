// The live page in the engines of Safari and Firefox: press the button, wait for the answer, look for sideways scroll and
// script errors, on a desktop window and on an iPhone's window size. Playwright is not a dependency of this repository;
// install it in a folder of its own and name that folder.
// usage: PLAYWRIGHT=/tmp/pw/node_modules/playwright/index.mjs node scripts/check-engines.mjs [url]
import { writeFileSync } from 'node:fs'

const { webkit, firefox, devices } = await import(process.env.PLAYWRIGHT ?? 'playwright')
const url = process.argv[2] ?? 'https://dryfork.vercel.app/'
const window = { viewport: { width: 1440, height: 789 } }
const runs = []
for (const [name, engine, context] of [
  ['WebKit, the engine of Safari', webkit, window],
  ['Firefox', firefox, window],
  ['WebKit with the window and touch of an iPhone 14', webkit, devices['iPhone 14']],
]) {
  const browser = await engine.launch()
  const page = await (await browser.newContext(context)).newPage()
  const errors = new Set()
  page.on('pageerror', (e) => errors.add(e.message.slice(0, 200)))
  page.on('console', (m) => m.type() === 'error' && errors.add(m.text().slice(0, 200)))
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForTimeout(2000)
  const started = Date.now()
  await page.click('#run')
  await page.waitForFunction(
    () => document.getElementById('computed').textContent.includes('Computed in'),
    null,
    {
      timeout: 180_000,
    },
  )
  const seconds = (Date.now() - started) / 1000
  await page.fill('#who', '155')
  await page.press('#who', 'Enter')
  runs.push({
    engine: name,
    version: browser.version(),
    ok: (await page.textContent('#computed')).includes('Same numbers as when the page was built'),
    secondsToRun: seconds,
    outcome: await page.textContent('#outcome'),
    computed: await page.textContent('#computed'),
    slot155: await page.textContent('#found'),
    sidewaysScroll: await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    problems: [...errors],
  })
  await browser.close()
}
const file = new URL('../evidence/engines.json', import.meta.url)
writeFileSync(
  file,
  `${JSON.stringify({ url, at: new Date().toISOString(), on: 'one Mac, M1 Max', runs }, null, 2)}\n`,
)
for (const r of runs)
  console.log(r.ok ? 'ok  ' : 'FAIL', r.engine, r.version, `${r.secondsToRun} s`, r.slot155, r.sidewaysScroll)
if (runs.some((r) => !r.ok || r.sidewaysScroll > 0)) process.exit(1)
