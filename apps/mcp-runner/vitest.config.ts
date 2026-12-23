import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', ['lcov', { projectRoot: '../..' }]],
      include: ['src/**/*.ts'],
      // Le point d'entrée de l'image lit l'environnement et lance le service : l'essai Docker du CI
      // le fait tourner, pas les tests.
      exclude: ['src/**/*.test.ts', 'src/main.ts', 'src/index.ts'],
      thresholds: {
        lines: 90,
        functions: 90,
        statements: 90,
        branches: 85,
      },
    },
  },
});
