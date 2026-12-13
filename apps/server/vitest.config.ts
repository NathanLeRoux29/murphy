import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The page extraction runs from its bundle: built once, before the tests.
    globalSetup: ['test/buildExtractor.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', ['lcov', { projectRoot: '../..' }]],
      include: ['src/**/*.ts'],
      exclude: [
        'src/server.ts',
        'src/google/connectCli.ts',
        'src/google/disconnectCli.ts',
        'src/exercises/importCli.ts',
        'src/**/*.test.ts',
        'test/**',
        'scripts/**',
        'perf/**',
      ],
      thresholds: {
        lines: 90,
        functions: 90,
        statements: 90,
        branches: 85,
      },
    },
  },
});
