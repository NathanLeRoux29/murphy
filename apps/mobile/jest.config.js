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

// Un fuseau fixe, et pas UTC : les tests ne dépendent plus du fuseau de la machine qui les
// lance. Les dates des cartes sont lues composante par composante, jamais converties.
process.env.TZ = 'Pacific/Kiritimati';

/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  // renderRouter installe une nouvelle horloge à chaque test : des microtâches mises sur l'horloge
  // d'un test précédent ne seraient jamais exécutées (lecture des flux bloquée).
  fakeTimers: { doNotFake: ['nextTick', 'queueMicrotask'] },
  // Le panneau animé du menu de côté ne se rend pas sous Jest : une doublure le remplace, le
  // reste du menu d'Expo Router est le vrai (voir le fichier). Ajouté aux fichiers de jest-expo.
  // Les modules natifs d'expo-notifications, d'expo-task-manager, d'expo-background-task,
  // d'expo-audio et d'expo-web-browser sont remplacés par doublure via moduleNameMapper.
  setupFiles: ['<rootDir>/test/drawerLayoutStandIn.tsx'],
  // Les icônes Lucide (issue #273) sont rendues pour de vrai, mais leur build CJS : le preset
  // résout la condition « react-native » du paquet, qui donne ses modules ES (.mjs), que Jest ne
  // peut pas charger. Les icônes sont importées chacune par son chemin (src/components/icons.ts,
  // pour ne pas embarquer toute la bibliothèque) : les deux motifs suivent.
  moduleNameMapper: {
    '^lucide-react-native/icons/(.*)$':
      '<rootDir>/node_modules/lucide-react-native/dist/cjs/icons/$1.js',
    '^lucide-react-native$':
      '<rootDir>/node_modules/lucide-react-native/dist/cjs/lucide-react-native.js',
    '^expo-notifications$': '<rootDir>/test/expoNotificationsStandIn.ts',
    '^expo-task-manager$': '<rootDir>/test/expoTaskManagerStandIn.ts',
    '^expo-background-task$': '<rootDir>/test/expoBackgroundTaskStandIn.ts',
    '^expo-audio$': '<rootDir>/test/expoAudioStandIn.ts',
    '^expo-web-browser$': '<rootDir>/test/expoWebBrowserStandIn.ts',
  },
  transformIgnorePatterns: [withFlashList, ...otherPatterns],
  collectCoverageFrom: ['src/**/*.{ts,tsx}'],
  coverageReporters: ['text', ['lcov', { projectRoot: '../..' }]],
  coverageThreshold: {
    global: { lines: 90, functions: 90, statements: 90, branches: 85 },
  },
};
