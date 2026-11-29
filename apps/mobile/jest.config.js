const { transformIgnorePatterns } = require('jest-expo/jest-preset');

// Le motif par défaut de jest-expo est gardé (Expo Router en a besoin) : on y ajoute seulement FlashList.
const [nodeModulesPattern = '', ...otherPatterns] = transformIgnorePatterns;
const withFlashList = nodeModulesPattern.replace('(?!(', '(?!(@shopify/flash-list|');
if (withFlashList === nodeModulesPattern) {
  throw new Error(
    'jest.config.js : le premier motif transformIgnorePatterns de jest-expo a changé de format, ' +
      "impossible d'y ajouter @shopify/flash-list. Adapter jest.config.js.",
  );
}

/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  transformIgnorePatterns: [withFlashList, ...otherPatterns],
  collectCoverageFrom: ['src/**/*.{ts,tsx}'],
  coverageReporters: ['text', ['lcov', { projectRoot: '../..' }]],
  coverageThreshold: {
    global: { lines: 90, functions: 90, statements: 90, branches: 85 },
  },
};
