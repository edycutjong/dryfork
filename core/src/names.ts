import { Integrity } from './errors.ts'
import type { Entries } from './keys.ts'

/**
 * Names that older runtimes did not have yet, with the last version that lacked them. A newer runtime
 * without one of them has changed what we read, and then the run stops.
 */
export const ABSENT_UP_TO: Readonly<Record<string, number>> = {
  PendingGammaEmission: 486,
  SubnetGammaEmission: 486,
  SubnetEmissionWeights: 478,
  SubnetEpochConsensus: 473,
}
const MINER_PAY_EVENT = 'IncentiveAlphaEmittedToMiners'

interface Named {
  spec: number
  entries: Entries
  registry: any
}

const hasEvent = (registry: any, name: string): boolean =>
  registry.metadata.pallets.some(
    (p: any) =>
      p.name.toString() === 'SubtensorModule' &&
      p.events.isSome &&
      registry.lookup
        .getSiType(p.events.unwrap().type)
        .def.asVariant.variants.some((v: any) => v.name.toString() === name),
  )

/**
 * Look every name up in the runtime's own metadata, as a storage entry, before anything is read under it. A name
 * that is gone would read as "empty", and empty looks like zero. Returns the names this runtime is too old to have.
 */
export function checkNames(f: Named, names: Iterable<string>, { event = true } = {}): string[] {
  const absent: string[] = []
  const gone: string[] = []
  for (const name of new Set(names)) {
    if (f.entries.has(`SubtensorModule.${name}`)) continue
    if (f.spec <= (ABSENT_UP_TO[name] ?? 0)) absent.push(name)
    else gone.push(name)
  }
  if (event && !hasEvent(f.registry, MINER_PAY_EVENT)) gone.push(`event ${MINER_PAY_EVENT}`)
  if (gone.length) {
    throw new Integrity(
      `runtime ${f.spec} changed what we read: it has no ${gone.join(', ')}. This version of dryfork cannot read its epochs`,
    )
  }
  return absent.sort()
}
