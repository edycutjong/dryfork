import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'

it('prints everything into a pipe before it leaves, although something keeps the process alive', () => {
  const leave = new URL('../src/leave.ts', import.meta.url)
  const code = `
    import { leave } from '${leave}'
    setInterval(() => {}, 1000)
    console.log('x'.repeat(1_000_000))
    leave(3)`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    maxBuffer: 2 ** 22,
    timeout: 10_000,
  })
  expect(r.stdout.length).toBe(1_000_001)
  expect(r.status).toBe(3)
})
