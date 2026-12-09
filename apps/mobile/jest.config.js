const { transformIgnorePatterns, moduleNameMapper } = require('jest-expo/jest-preset');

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

// Un fuseau fixe, et pas UTC : les tests ne dépendent plus du fuseau de la machine qui les
// lance. Les dates des cartes sont lues composante par composante, jamais converties.
process.env.TZ = 'Pacific/Kiritimati';

/** @type {import('jest').Config} */
module.exports = {
  // `expo-notifications` parle à des modules natifs absents sous Jest : la doublure le remplace
  // partout, celui de jest-expo laissant des réponses `undefined` là où l'appli attend un objet.
  moduleNameMapper: {
    ...moduleNameMapper,
    '^expo-notifications$': '<rootDir>/test/expoNotificationsStandIn.ts',
  },
  preset: 'jest-expo',
  // renderRouter installe une nouvelle horloge à chaque test : des microtâches mises sur l'horloge
  // d'un test précédent ne seraient jamais exécutées (lecture des flux bloquée).
  fakeTimers: { doNotFake: ['nextTick', 'queueMicrotask'] },
  // Le panneau animé du menu de côté ne se rend pas sous Jest : une doublure le remplace, le reste
  // du menu d'Expo Router est le vrai (voir le fichier). Les modules natifs d'expo-notifications
  // sont remplacés par une doublure qui enregistre ce que l'appli demande (voir le fichier).
  // Ajoutés aux fichiers de jest-expo.
  setupFiles: [
    '<rootDir>/test/drawerLayoutStandIn.tsx',
    '<rootDir>/test/expoNotificationsStandIn.ts',
  ],
  transformIgnorePatterns: [withFlashList, ...otherPatterns],
  collectCoverageFrom: ['src/**/*.{ts,tsx}'],
  coverageReporters: ['text', ['lcov', { projectRoot: '../..' }]],
  coverageThreshold: {
    global: { lines: 90, functions: 90, statements: 90, branches: 85 },
  },
};
