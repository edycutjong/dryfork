import type { Report, SubnetFacts } from '@dryfork/core'

/** What the page asks its worker, and what comes back. */
export type Ask =
  /** `data`: the folder the subnet's file is read from, when the nightly one is newer than the page's own */
  | { type: 'run'; id: number; netuid: number; change: string; live: boolean; data?: string }
  | { type: 'load'; id: number; netuid: number }

export type Answer =
  | { type: 'step'; id: number; text: string; waiting?: number }
  /** the unchanged side is compared; the epoch with the change in it has not run yet */
  | { type: 'checked'; id: number; entries: number; equal: number }
  | {
      type: 'done'
      id: number
      report: Report
      seconds: number
      /** where the state came from: the file that came with the page, or the public node */
      from: 'snapshot' | 'node' | 'both'
    }
  | { type: 'loaded'; id: number; facts: SubnetFacts; offered: string[] }
  | { type: 'failed'; id: number; name: string; message: string }
