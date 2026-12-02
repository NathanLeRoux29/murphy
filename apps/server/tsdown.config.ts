import { defineConfig, type UserConfig } from 'tsdown';

const common = {
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  // A few files, overwritten by each build: nothing to clean.
  clean: false,
  dts: false,
} satisfies UserConfig;

export default defineConfig([
  {
    ...common,
    name: 'server',
    entry: { server: 'src/server.ts' },
    // `dist/server.js`: the package is ESM.
    fixedExtension: false,
    deps: {
      // The workspace package is shipped as TypeScript sources: it must be bundled.
      alwaysBundle: ['@murphy/shared'],
      // Native module: installed at deployment with the other `dependencies`, never bundled.
      neverBundle: ['better-sqlite3'],
      // Nothing else from node_modules is bundled: every import left is a runtime dependency.
      // `marked` is the shared package's own (the renumbering of the sources), never imported
      // by the server itself: bundled with it, pure JavaScript.
      onlyBundle: ['marked'],
    },
  },
  {
    ...common,
    // The page extraction runs in a process of its own, which may read one file and nothing
    // else (src/web/extraction.ts): `dist/extractor.mjs`, its packages bundled in. `.mjs`, so
    // that Node needs no `package.json` to know it is a module.
    name: 'extractor',
    entry: { extractor: 'src/web/extractor.ts' },
    fixedExtension: true,
    deps: {
      alwaysBundle: [/./],
      onlyBundle: false,
      // Node's own modules only: anything else could not be read.
      onlyImport: [],
    },
  },
]);
