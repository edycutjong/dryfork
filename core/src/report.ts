import type { Proof } from './prove.ts'

/** A proof in words. A verdict never stands without its counts. */
export function describeProof(p: Proof): string {
  const lines = [
    `Subnet ${p.netuid}, block ${p.block}: ${p.verdict}`,
    `  compared     ${p.equal} of ${p.entries} values are the same bytes as on mainnet`,
    `  moved        ${p.movedEqual} of ${p.moved} values this epoch changed are the same bytes`,
    `  whole block  ${p.wholeBlock.equal} of ${p.wholeBlock.keys} values the fork wrote`,
  ]
  if (p.transactions) {
    const t = p.transactions
    lines.push(
      `  transactions ${t.applied} of ${t.inBlock} applied; without them ${t.differentWithout} values differed`,
    )
    for (const n of t.notApplied) lines.push(`    not applied: ${n}`)
  }
  for (const d of p.differences) lines.push(`    differs: ${d.name} ${d.key}`)
  if (p.absent.length) lines.push(`  not in runtime ${p.spec}: ${p.absent.join(', ')}`)
  lines.push(`  mainnet      ${p.mainnetHash}`)
  lines.push(
    `  took         ${p.seconds.toFixed(1)} s, ${p.requests} read requests, ${p.throttled} throttled`,
  )
  return lines.join('\n')
}
