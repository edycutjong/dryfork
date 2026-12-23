/** Arguments that make no sense, or name something that does not exist. Exit code 2. */
export class Usage extends Error {
  override name = 'Usage'
}
/** A file or a runtime is not what it should be: wrong checksum, or a name we read is gone. Exit code 6. */
export class Integrity extends Error {
  override name = 'Integrity'
}
/** The question has no answer in this epoch: the setting does not act in one, or the pot cannot be divided again. Exit code 8. */
export class NothingToMeasure extends Error {
  override name = 'NothingToMeasure'
}
/** The chain's own rules refuse the change. Exit code 9. */
export class ChainRefused extends Error {
  override name = 'ChainRefused'
  /** the chain's error, for example "subtensorModule.TxRateLimitExceeded" */
  readonly reason: string
  constructor(what: string, reason: string, hint = '') {
    super(`the chain refused ${what}: ${reason}${hint && `. ${hint}`}`)
    this.reason = reason
  }
}
/** Something that could reach a real key or the real chain. Exit code 5. */
export class Unsafe extends Error {
  override name = 'Unsafe'
}
