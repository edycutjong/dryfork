/**
 * The engine keeps the process alive, so the command has to end it. A pipe takes what we print in pieces:
 * leave only when all of it has gone through.
 */
export const leave = (code: number): void => {
  process.stdout.write('', () => process.stderr.write('', () => process.exit(code)))
}
