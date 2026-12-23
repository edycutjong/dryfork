import type { Upstream } from '../src/guard.ts'

/** A node with a handful of keys. It records every request that reaches it. */
export class FakeNode implements Upstream {
  readonly log: string[] = []
  readonly state: Record<string, string>
  constructor(state: Record<string, string> = {}) {
    this.state = state
  }
  async send(method: string, p: any[]): Promise<any> {
    this.log.push(method)
    if (method === 'state_queryStorageAt') {
      return [{ block: p[1], changes: p[0].map((k: string) => [k, this.state[k] ?? null]) }]
    }
    if (method === 'state_getKeysPaged') {
      const [prefix, count, start] = p
      return Object.keys(this.state)
        .sort()
        .filter((k) => k.startsWith(prefix) && k > start)
        .slice(0, count)
    }
    return `answer to ${method}`
  }
}
