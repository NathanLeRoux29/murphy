import { defineConfig } from 'tsdown';

export default defineConfig({
  // The page extraction runs in a process of its own: `dist/extractor.js`, next to the server,
  // where `extractArticle` (src/web/pageText.ts) forks it.
  entry: { server: 'src/server.ts', extractor: 'src/web/extractor.ts' },
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  // `dist/server.js`: the package is ESM.
  fixedExtension: false,
  // Two files, overwritten by each build: nothing to clean.
  clean: false,
  dts: false,
  deps: {
    // The workspace package is shipped as TypeScript sources: it must be bundled.
    alwaysBundle: ['@murphy/shared'],
    // Native module: installed at deployment with the other `dependencies`, never bundled.
    neverBundle: ['better-sqlite3'],
    // Nothing from node_modules is bundled: every import left is a runtime dependency.
    onlyBundle: [],
  },
});
