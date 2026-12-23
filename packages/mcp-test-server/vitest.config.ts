import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', ['lcov', { projectRoot: '../..' }]],
      include: ['src/**/*.ts'],
      // Le binaire stdio tourne dans un processus à part : ses tests (stdio.test.ts) le lancent,
      // sans couverture.
      exclude: ['src/**/*.test.ts', 'src/index.ts', 'src/cli.ts', 'src/stdio.ts'],
      thresholds: {
        lines: 90,
        functions: 90,
        statements: 90,
        branches: 85,
      },
    },
  },
});
