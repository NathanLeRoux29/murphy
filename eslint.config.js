import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    '**/coverage/',
    '**/.expo/',
    '**/android/',
    '**/ios/',
    // Copies de travail des agents (.claude/worktrees/) : un autre dépôt, déjà vérifié par sa PR.
    '.claude/',
  ]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
    },
  },
  {
    files: ['eslint.config.js', '**/*.config.{js,ts}'],
    languageOptions: { globals: globals.node },
  },
  {
    // Les scripts lancés à la main par le développeur (génération d'icônes, de sonnerie).
    files: ['apps/*/scripts/**'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['apps/server/src/**'],
    rules: { 'no-console': 'error' },
  },
  {
    files: ['apps/mobile/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    files: ['apps/mobile/**/*.{ts,tsx}'],
    // Les icônes Lucide sont importées chacune par son chemin (src/components/icons.ts) : l'index
    // du paquet embarque toutes les icônes dans le bundle, Metro n'élague pas (issue #273). Les
    // types, eux, peuvent venir de l'index : un `import type` est effacé.
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'lucide-react-native',
              allowTypeImports: true,
              message:
                'Importer les icônes par leur chemin depuis src/components/icons.ts : l’index du paquet embarque toute la bibliothèque dans le bundle.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ['**/*.cjs', 'apps/mobile/*.config.js'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  prettier,
]);
