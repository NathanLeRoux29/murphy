import { defineConfig } from 'vitest/config';

/** Performance tests: kept out of the unit tests and of the coverage. */
export default defineConfig({
  test: {
    include: ['perf/**/*.perf.ts'],
    coverage: { enabled: false },
    // The median test makes 240 requests to the app and 310 to the fake model, the relay test 40 to
    // the app: generous, so that a slow shared runner fails on the gate, not on time.
    testTimeout: 120_000,
  },
});
