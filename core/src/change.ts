import { NothingToMeasure, Usage } from './errors.ts'

/** One thing a user can change. It always comes from text, so every caller goes through the same parser. */
export type Change =
  | { kind: 'setting'; text: string; setting: Setting; value: unknown }
  | { kind: 'split'; text: string; parts: Partial<Record<SplitPart, number | 'rest'>> }
  | { kind: 'silence'; text: string; uid: number }
  | { kind: 'stake'; text: string; uid: number; rao: bigint }
  | { kind: 'weights'; text: string; rows: WeightRow[] }
export type ChangeKind = Change['kind']

export interface WeightRow {
  validator: number
  mechanism: number
  weights: Record<string, number>
}

export const SPLIT_PARTS = ['burn', 'recycle', 'owner', 'validator', 'miner'] as const
export type SplitPart = (typeof SPLIT_PARTS)[number]

export interface Setting {
  name: string
  /** the call in the chain's AdminUtils pallet */
  call: string
  /** where the chain keeps the value */
  entry: string
  /** the chain's name for this setting's own timer; null for the split between mechanisms, which has another */
  timer: string | null
  moves: 'miners and validators' | 'validators only'
  sender: 'owner' | 'root'
  /** what the user may type, in words */
  accepts: string
  parse(text: string): unknown
  /** arguments of the call after the subnet number */
  args(value: any): unknown[]
}

const bad = (name: string, accepts: string, text: string) =>
  new Usage(`${name} takes ${accepts}, not "${text}"`)
const oneOf = (words: Record<string, unknown>) => (text: string) =>
  Object.hasOwn(words, text) ? words[text] : undefined
const onOff = oneOf({ on: true, off: false })
const whole = (text: string) => (/^\d{1,15}$/.test(text) ? Number(text) : undefined)
const list = (text: string) => {
  const values = text.split(',').map((t) => whole(t.trim()))
  return values.every((v) => v !== undefined) ? values : undefined
}
const pair = (text: string) => {
  const values = list(text)
  return values?.length === 2 ? values : undefined
}

const setting = (
  name: string,
  call: string,
  entry: string,
  timer: string | null,
  moves: Setting['moves'],
  accepts: string,
  parse: (text: string) => unknown,
  more: Partial<Setting> = {},
): Setting => ({
  name,
  call,
  entry,
  timer,
  moves,
  sender: 'owner',
  accepts,
  parse,
  args: (v) => [v],
  ...more,
})

const ALL = 'miners and validators'
const VALIDATORS = 'validators only'

/** Settings that act inside the epoch. The chain checks the bounds; we print its answer. */
export const SETTINGS: readonly Setting[] = [
  setting(
    'epoch_consensus',
    'sudoSetEpochConsensus',
    'SubnetEpochConsensus',
    'EpochConsensus',
    ALL,
    'yuma or null',
    oneOf({ yuma: 'Yuma', null: 'Null' }),
  ),
  setting(
    'activity_cutoff_factor',
    'sudoSetActivityCutoffFactor',
    'ActivityCutoffFactorMilli',
    'ActivityCutoffFactorMilli',
    ALL,
    'thousandths of a tempo, 1000 to 50000',
    whole,
  ),
  setting(
    'mechanism_split',
    'sudoSetMechanismEmissionSplit',
    'MechanismEmissionSplit',
    null,
    ALL,
    'one share per mechanism with the sum 65535, for example 32767,32768',
    list,
  ),
  setting('yuma3_enabled', 'sudoSetYuma3Enabled', 'Yuma3On', 'Yuma3Enabled', VALIDATORS, 'on or off', onOff),
  setting(
    'liquid_alpha_enabled',
    'sudoSetLiquidAlphaEnabled',
    'LiquidAlphaOn',
    'LiquidAlphaEnabled',
    VALIDATORS,
    'on or off',
    onOff,
  ),
  setting(
    'liquid_alpha_consensus_mode',
    'sudoSetLiquidAlphaConsensusMode',
    'LiquidAlphaConsensusMode',
    'LiquidAlphaConsensusMode',
    VALIDATORS,
    'current, previous or auto',
    oneOf({ current: 'Current', previous: 'Previous', auto: 'Auto' }),
  ),
  setting(
    'alpha_values',
    'sudoSetAlphaValues',
    'AlphaValues',
    'AlphaValues',
    VALIDATORS,
    'low,high in 65535ths',
    pair,
    { args: (v: number[]) => v },
  ),
  setting(
    'bonds_moving_avg',
    'sudoSetBondsMovingAverage',
    'BondsMovingAverage',
    'BondsMovingAverage',
    VALIDATORS,
    'millionths, at most 975000 for an owner',
    whole,
  ),
  setting(
    'bonds_penalty',
    'sudoSetBondsPenalty',
    'BondsPenalty',
    'BondsPenalty',
    VALIDATORS,
    '65535ths',
    whole,
  ),
  setting('kappa', 'sudoSetKappa', 'Kappa', null, ALL, '65535ths', whole, { sender: 'root' }),
  setting(
    'max_validators',
    'sudoSetMaxAllowedValidators',
    'MaxAllowedValidators',
    null,
    ALL,
    'a whole number',
    whole,
    { sender: 'root' },
  ),
]

/** Settings owners know that decide nothing in an epoch, with the reason. */
export const NOT_IN_AN_EPOCH: Readonly<Record<string, string>> = {
  tempo: 'it changes how many blocks fill the pot, so before and after would not be the same kind of number',
  immunity_period: 'it protects new slots from being replaced, and pays nobody',
  min_burn: 'it sets the price of a registration',
  max_burn: 'it sets the price of a registration',
  burn_half_life: 'it sets the price of a registration',
  burn_increase_mult: 'it sets the price of a registration',
  registration_allowed: 'it opens or closes registration',
  max_regs_per_block: 'it limits registrations',
  target_regs_per_interval: 'it limits registrations',
  difficulty: 'it sets the work of a registration',
  min_difficulty: 'it sets the work of a registration',
  max_difficulty: 'it sets the work of a registration',
  adjustment_alpha: 'it sets the price of a registration',
  adjustment_interval: 'it sets the price of a registration',
  serving_rate_limit: 'it limits how often a miner may announce its address',
  weights_rate_limit: 'it limits how often a validator may set weights',
  weights_version: 'it is checked when weights are set, not in the epoch',
  min_allowed_weights: 'it is checked when weights are set, not in the epoch',
  max_weights_limit: 'it is checked when weights are set, not in the epoch',
  commit_reveal_weights_enabled: 'it is used when weights are set, not in the epoch',
  transfers_enabled: 'it allows or stops transfers of stake',
}

const parseSetting = (text: string, body: string): Change => {
  const at = body.indexOf('=')
  if (at < 1) throw new Usage(`--set needs name=value, not "${body}"`)
  const name = body.slice(0, at).trim()
  const typed = body.slice(at + 1).trim()
  const found = SETTINGS.find((s) => s.name === name)
  if (!found) {
    const why = Object.hasOwn(NOT_IN_AN_EPOCH, name) ? NOT_IN_AN_EPOCH[name] : undefined
    if (why) throw new NothingToMeasure(`${name} cannot be measured in one epoch: ${why}`)
    throw new Usage(`unknown setting "${name}". Known: ${SETTINGS.map((s) => s.name).join(', ')}`)
  }
  const value = found.parse(typed)
  if (value === undefined) throw bad(name, found.accepts, typed)
  return { kind: 'setting', text, setting: found, value }
}

const parseSplit = (text: string, body: string): Change => {
  const parts: Partial<Record<SplitPart, number | 'rest'>> = {}
  for (const item of body.split(',')) {
    const [name, share, more] = item.split('=').map((t) => t.trim())
    if (!SPLIT_PARTS.includes(name as SplitPart) || !share || more !== undefined)
      throw new Usage(`--split takes ${SPLIT_PARTS.join(', ')} with a percent each, not "${item}"`)
    if (parts[name as SplitPart] !== undefined) throw new Usage(`--split names ${name} twice`)
    if (share !== 'rest' && !(/^\d+(\.\d{1,6})?$/.test(share) && Number(share) <= 100))
      throw new Usage(`${name} needs a percent from 0 to 100 or "rest", not "${share}"`)
    parts[name as SplitPart] = share === 'rest' ? 'rest' : Number(share)
  }
  if (Object.values(parts).filter((p) => p === 'rest').length !== 1)
    throw new Usage('exactly one part of --split must be "rest", so that the shares add up')
  return { kind: 'split', text, parts }
}

const parseSlot = (name: string, text: string): number => {
  const uid = whole(text)
  if (uid === undefined || uid > 65_535) throw new Usage(`${name} needs a slot number, not "${text}"`)
  return uid
}

const parseStake = (text: string, body: string): Change => {
  const m = /^(\d+)=([+-])(\d+)(?:\.(\d{1,9}))?$/.exec(body)
  if (!m) throw new Usage(`--stake needs slot=+TAO or slot=-TAO, for example 12=+100, not "${body}"`)
  const rao = BigInt(m[3]!) * 1_000_000_000n + BigInt((m[4] ?? '').padEnd(9, '0'))
  if (rao === 0n) throw new Usage('--stake needs an amount above 0')
  return { kind: 'stake', text, uid: parseSlot('--stake', m[1]!), rao: m[2] === '-' ? -rao : rao }
}

const parseWeights = (text: string, body: string): Change => {
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    throw new Usage('--weights needs a JSON file: {"validator": 12, "mechanism": 0, "weights": {"5": 0.25}}')
  }
  const rows = (Array.isArray(json) ? json : [json]).map((row: any): WeightRow => {
    const { validator, mechanism = 0, weights } = row ?? {}
    const slot = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 65_535
    if (!slot(validator) || !slot(mechanism) || typeof weights !== 'object' || !weights)
      throw new Usage('each row of --weights needs "validator" and "weights", and may name a "mechanism"')
    const entries = Object.entries(weights)
    for (const [uid, share] of entries) {
      if (!/^\d{1,5}$/.test(uid) || typeof share !== 'number' || !(share >= 0) || !Number.isFinite(share))
        throw new Usage(`weight "${uid}": ${JSON.stringify(share)} is not a share of 0 or more for a slot`)
    }
    if (!entries.some(([, share]) => (share as number) > 0))
      throw new Usage(`the weights of validator ${validator} are all 0`)
    return { validator, mechanism, weights }
  })
  const seen = new Set(rows.map((r) => `${r.validator}/${r.mechanism}`))
  if (!rows.length || seen.size !== rows.length)
    throw new Usage('--weights needs one row per validator and mechanism')
  return { kind: 'weights', text, rows }
}

/**
 * The only way in for a change: "--set epoch_consensus=null", "--split miner=33,validator=rest",
 * "--silence 12", "--stake 12=+100" or "--weights <json>".
 */
export function parseChange(text: string): Change {
  const m = /^--(set|split|silence|stake|weights)[ =]([\s\S]+)$/.exec(text.trim())
  if (!m) throw new Usage(`not a change: "${text}"`)
  const body = m[2]!.trim()
  const clean = `--${m[1]} ${body}`
  if (m[1] === 'set') return parseSetting(clean, body)
  if (m[1] === 'split') return parseSplit(clean, body)
  if (m[1] === 'stake') return parseStake(clean, body)
  if (m[1] === 'weights') return parseWeights(clean, body)
  return { kind: 'silence', text: clean, uid: parseSlot('--silence', body) }
}
