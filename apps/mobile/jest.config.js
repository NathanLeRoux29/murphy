const { transformIgnorePatterns } = require('jest-expo/jest-preset');

// Le motif par défaut de jest-expo est gardé (Expo Router en a besoin) : on y ajoute seulement FlashList.
const [nodeModulesPattern, ...otherPatterns] = transformIgnorePatterns;

/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  transformIgnorePatterns: [
    nodeModulesPattern.replace('(?!(', '(?!(@shopify/flash-list|'),
    ...otherPatterns,
  ],
  collectCoverageFrom: ['src/**/*.{ts,tsx}'],
  coverageReporters: ['text', ['lcov', { projectRoot: '../..' }]],
  coverageThreshold: {
    global: { lines: 90, functions: 90, statements: 90, branches: 85 },
  },
};
