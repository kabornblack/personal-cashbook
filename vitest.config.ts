import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

export default defineConfig(({ mode }) => ({
  test: {
    environment: 'node',
    // A failure is also written in full to test-failures/ (see the reporter).
    reporters: ['default', './scripts/failure-reporter.ts'],
    // Never cut a message or a diff short, so that a failure that will not repeat
    // can still be read from the file.
    diff: { truncateThreshold: 0 },
    include: ['src/**/*.test.ts', 'tests/**/*.test.{ts,tsx}'],
    // One database is shared, and the TRUNCATE tests lock every table: parallel
    // files can deadlock against them.
    fileParallelism: false,
    // Empty prefix: tests also need the non-VITE_ variables from .env.local.
    env: { ...loadEnv(mode, process.cwd(), ''), DEBUG_PRINT_LIMIT: '200000' },
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
}))
