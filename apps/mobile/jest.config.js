const { transformIgnorePatterns } = require('jest-expo/jest-preset');

// Le motif par défaut de jest-expo est gardé (Expo Router en a besoin) : on y ajoute seulement
// FlashList, et les dépendances de react-native-marked publiées en modules ES ou en TypeScript.
const TRANSFORMED = [
  '@shopify/flash-list',
  'marked',
  'github-slugger',
  'html-entities',
  'svg-parser',
  '@jsamr',
];
const [nodeModulesPattern = '', ...otherPatterns] = transformIgnorePatterns;
const withFlashList = nodeModulesPattern.replace('(?!(', `(?!(${TRANSFORMED.join('|')}|`);
if (withFlashList === nodeModulesPattern) {
  throw new Error(
    'jest.config.js : le premier motif transformIgnorePatterns de jest-expo a changé de format, ' +
      "impossible d'y ajouter @shopify/flash-list. Adapter jest.config.js.",
  );
}

/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  // renderRouter installe une nouvelle horloge à chaque test : des microtâches mises sur l'horloge
  // d'un test précédent ne seraient jamais exécutées (lecture des flux bloquée).
  fakeTimers: { doNotFake: ['nextTick', 'queueMicrotask'] },
  transformIgnorePatterns: [withFlashList, ...otherPatterns],
  collectCoverageFrom: ['src/**/*.{ts,tsx}'],
  coverageReporters: ['text', ['lcov', { projectRoot: '../..' }]],
  coverageThreshold: {
    global: { lines: 90, functions: 90, statements: 90, branches: 85 },
  },
};
