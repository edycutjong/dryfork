import type { Snapshot } from '../../src/snapshot.ts'

const sizes = (s: Snapshot) =>
  new Map([...s.states].map(([h, x]) => [h, new Set([...x.kv.keys(), ...x.bare])]))

/** What `s` learns while `run` uses it, and nothing it held before: a small file beside a big one. */
export async function learned(s: Snapshot, blank: Snapshot, run: () => Promise<unknown>): Promise<Snapshot> {
  const had = sizes(s)
  const answers = new Set(s.answers.keys())
  await run()
  for (const [hash, x] of s.states) {
    const old = had.get(hash)
    blank.states.set(hash, {
      kv: new Map([...x.kv].filter(([k]) => !old?.has(k))),
      bare: new Set([...x.bare].filter((k) => !old?.has(k))),
      spans: x.spans,
    })
  }
  for (const [k, v] of s.answers) if (!answers.has(k)) blank.answers.set(k, v)
  return blank
}

export function add(s: Snapshot, extra: Snapshot): Snapshot {
  for (const [k, v] of extra.answers) s.answers.set(k, v)
  for (const [hash, x] of extra.states) {
    const own = s.states.get(hash)
    if (!own) s.states.set(hash, x)
    else {
      for (const [k, v] of x.kv) own.kv.set(k, v)
      for (const k of x.bare) if (!own.kv.has(k)) own.bare.add(k)
      own.spans = x.spans
      own.sorted = undefined
    }
  }
  return s
}
