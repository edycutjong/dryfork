/**
 * The next version, read from the commits since the last release tag, and written into every file that names it.
 *
 *   node scripts/release.ts next      prints version= and release= for GITHUB_OUTPUT
 *   node scripts/release.ts set 1.2.3 writes the version into the packages
 *   node scripts/release.ts check     fails when the files do not agree
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export type Bump = 'major' | 'minor' | 'patch'

/** what one commit message asks for; docs, chore, test, refactor, style, ci and unmarked commits ask for nothing */
export function bumpOf(message: string): Bump | undefined {
  const [subject = ''] = message.split('\n')
  const [, type, breaking] = /^(\w+)(?:\([^)]*\))?(!)?: /.exec(subject) ?? []
  if ((type && breaking) || /^BREAKING CHANGE: /m.test(message)) return 'major'
  if (type === 'feat') return 'minor'
  return type === 'fix' || type === 'perf' ? 'patch' : undefined
}

export function nextVersion(current: string, messages: string[]): string | undefined {
  const [major, minor, patch] = current.split('.').map(Number) as [number, number, number]
  const asked = messages.map(bumpOf)
  if (asked.includes('major')) return `${major + 1}.0.0`
  if (asked.includes('minor')) return `${major}.${minor + 1}.0`
  return asked.includes('patch') ? `${major}.${minor}.${patch + 1}` : undefined
}

const at = (file: string) => new URL(`../${file}`, import.meta.url)
const read = (file: string) => readFileSync(at(file), 'utf8')
const git = (...args: string[]) => execFileSync('git', args, { cwd: at('.'), encoding: 'utf8' }).trim()
const PACKAGES = ['package.json', 'core/package.json', 'cli/package.json', 'web/package.json']
const PYTHON = /^version = "([^"]+)"$/m

/** every place that names our version, as [where, version] */
function named(): [string, string][] {
  const lock = JSON.parse(read('package-lock.json'))
  const ours = ['', 'core', 'cli', 'web'].map((k) => [`package-lock.json ${k}`, lock.packages[k].version])
  const inner = ['cli', 'web'].map((k) => [`${k} needs core`, dependency(`${k}/package.json`)])
  return [
    ...PACKAGES.map((f) => [f, JSON.parse(read(f)).version]),
    ...inner,
    ['package-lock.json', lock.version],
    ...ours,
    ['pyproject.toml', PYTHON.exec(read('pyproject.toml'))?.[1]],
  ] as [string, string][]
}
const dependency = (file: string) => JSON.parse(read(file)).dependencies['@dryfork/core']

function set(version: string) {
  const json = (file: string, change: (x: any) => void) => {
    const x = JSON.parse(read(file))
    change(x)
    writeFileSync(at(file), `${JSON.stringify(x, null, 2)}\n`)
  }
  const one = (x: any) => {
    x.version = version
    if (x.dependencies?.['@dryfork/core']) x.dependencies['@dryfork/core'] = version
  }
  for (const file of PACKAGES) json(file, one)
  json('package-lock.json', (lock) => {
    lock.version = version
    for (const k of ['', 'core', 'cli', 'web']) one(lock.packages[k])
  })
  writeFileSync(at('pyproject.toml'), read('pyproject.toml').replace(PYTHON, `version = "${version}"`))
}

function next() {
  const current = JSON.parse(read('package.json')).version as string
  const last = git('tag', '--list', 'v*.*.*', '--merged', 'HEAD', '--sort=-v:refname').split('\n')[0]
  // the first release is the version the files already have
  if (!last) return { version: current, release: true }
  if (last !== `v${current}`) throw new Error(`the last release is ${last}, but the files say ${current}`)
  const messages = git('log', '--format=%B%x00', `${last}..HEAD`)
    .split('\0')
    .map((m) => m.trim())
  const version = nextVersion(current, messages)
  return { version: version ?? current, release: version !== undefined }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [what, version] = process.argv.slice(2)
  if (what === 'next') for (const [k, v] of Object.entries(next())) console.log(`${k}=${v}`)
  else if (what === 'set' && /^\d+\.\d+\.\d+$/.test(version ?? '')) set(version!)
  else if (what === 'check') {
    const all = named()
    if (new Set(all.map(([, v]) => v)).size !== 1) {
      console.error(all.map(([file, v]) => `${v}  ${file}`).join('\n'))
      process.exit(1)
    }
    console.log(`${all[0]![1]} in all ${all.length} places`)
  } else throw new Error('use: release.ts next | set <x.y.z> | check')
}
