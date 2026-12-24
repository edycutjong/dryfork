import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['{core,cli,web}/test/**/*.test.ts'],
    coverage: {
      include: ['core/src/**', 'cli/src/**'],
      reporter: ['text-summary', 'json-summary'],
      // a little under what was measured (evidence/coverage.json); code run in a child process is not counted
      thresholds: { lines: 80, statements: 78, functions: 78, branches: 68 },
    },
  },
})
