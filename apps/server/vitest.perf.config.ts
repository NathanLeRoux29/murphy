import { defineConfig } from 'vitest/config';

/** Performance tests: kept out of the unit tests and of the coverage. */
export default defineConfig({
  test: {
    include: ['perf/**/*.perf.ts'],
    coverage: { enabled: false },
    // About 200 requests per attempt: generous, so that a slow shared runner fails on the gate, not on time.
    testTimeout: 120_000,
  },
});
