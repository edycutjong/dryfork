import { largestValidator } from './apply.ts'
import { effective } from './engine.ts'
import { toNumber, u16le } from './keys.ts'
import { epochMode } from './pay.ts'
import { newSplit, ONE, readSplit } from './pots.ts'
import type { EpochFork } from './prove.ts'

const DEFAULT_SPLIT = '--split owner=18,validator=41,miner=rest'
/** the most common other split on 23 December 2026 */
const COMMON_SPLIT = '--split miner=33,validator=rest'

/**
 * The questions dryfork asks about a subnet when nobody asks one, in an order fixed before any of them had been run:
 * the split, then the changes inside the epoch by how often owners make them.
 */
export async function offeredChanges({ f, netuid }: EpochFork): Promise<string[]> {
  const sub = u16le(netuid)
  const { split, gamma } = await readSplit(f, f.layer, netuid)
  const usual = newSplit(split, 0n, { owner: 18, validator: 41, burn: 0, recycle: 0, miner: 'rest' })
  // the chain writes its default as sixteen-bit fractions, repeated, so it is not exactly 18, 41 and 41
  const near = (a: bigint, b: bigint) => (a > b ? a - b : b - a) < ONE / 10_000n
  const onDefault =
    gamma === 0n && (['owner', 'validator', 'miner'] as const).every((p) => near(split[p], usual[p]))
  const mechanisms = toNumber(await effective(f, f.layer, 'MechanismCountCurrent', sub)) || 1
  const yuma3 = (await effective(f, f.layer, 'Yuma3On', sub)) === '0x01'
  const share = Math.floor(65_535 / mechanisms)
  return [
    onDefault ? COMMON_SPLIT : DEFAULT_SPLIT,
    `--set epoch_consensus=${(await epochMode(f, f.layer, netuid)) === 'null' ? 'yuma' : 'null'}`,
    '--set activity_cutoff_factor=1000',
    ...(mechanisms > 1
      ? [
          `--set mechanism_split=${Array.from({ length: mechanisms }, (_, i) => (i ? share : 65_535 - share * (mechanisms - 1))).join(',')}`,
        ]
      : []),
    `--silence ${await largestValidator(f, f.layer, netuid)}`,
    `--set yuma3_enabled=${yuma3 ? 'off' : 'on'}`,
  ]
}

/** One example of everything else a user can type, so that a snapshot also holds what those questions read. */
export async function otherChanges({ f, netuid }: EpochFork): Promise<string[]> {
  const liquid = (await effective(f, f.layer, 'LiquidAlphaOn', u16le(netuid))) === '0x01'
  const validator = await largestValidator(f, f.layer, netuid)
  const slots = toNumber(await effective(f, f.layer, 'SubnetworkN', u16le(netuid)))
  const weights = { [slots - 1]: 1, [slots - 2]: 3 }
  return [
    `--set liquid_alpha_enabled=${liquid ? 'off' : 'on'}`,
    '--set liquid_alpha_consensus_mode=current',
    '--set alpha_values=45875,58982',
    '--set bonds_moving_avg=800000',
    '--set bonds_penalty=0',
    '--set kappa=40000',
    '--set max_validators=8',
    `--stake ${validator}=+100`,
    `--stake ${validator}=-1`,
    `--weights ${JSON.stringify([{ validator, mechanism: 0, weights }])}`,
  ]
}
