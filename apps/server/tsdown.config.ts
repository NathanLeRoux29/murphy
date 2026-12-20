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

/** The bundles of the server and of its commands: each one a single file at the root of `dist/`. */
const serverBundle = {
  ...common,
  // `dist/<name>.js`: the package is ESM.
  fixedExtension: false,
  deps: {
    // The workspace package is shipped as TypeScript sources: it must be bundled.
    alwaysBundle: ['@murphy/shared'],
    // Native module: installed at deployment with the other `dependencies`, never bundled.
    neverBundle: ['better-sqlite3'],
    // Nothing else from node_modules is bundled: every import left is a runtime dependency.
    // `marked` and `html-entities` are the shared package's own (the renumbering of the
    // sources), never imported by the server itself: bundled with it, pure JavaScript.
    onlyBundle: ['marked', 'html-entities'],
  },
} satisfies UserConfig;

/**
 * The bundle of a process that may read its own file and nothing else: every package in it,
 * Node's own modules alone imported.
 */
const isolatedBundle = {
  ...common,
  fixedExtension: true,
  deps: {
    alwaysBundle: [/./],
    onlyBundle: false,
    // Node's own modules only: anything else could not be read.
    onlyImport: [],
  },
} satisfies UserConfig;

export default defineConfig([
  { ...serverBundle, name: 'server', entry: { server: 'src/server.ts' } },
  // The commands of the Google Calendar, run where the server runs, in the image too
  // (`docker exec -it murphy node dist/google-connect.js`): one config each, so that no chunk is
  // shared, and `../drizzle` is right from each of them.
  {
    ...serverBundle,
    name: 'google-connect',
    entry: { 'google-connect': 'src/google/connectCli.ts' },
  },
  {
    ...serverBundle,
    name: 'google-disconnect',
    entry: { 'google-disconnect': 'src/google/disconnectCli.ts' },
  },
  // The page extraction runs in a process of its own, which may read one file and nothing else
  // (src/web/extraction.ts): `dist/extractor.mjs`, its packages bundled in. `.mjs`, so that Node
  // needs no `package.json` to know it is a module.
  { ...isolatedBundle, name: 'extractor', entry: { extractor: 'src/web/extractor.ts' } },
  // The documents are read the same way (src/documents/extraction.ts): PDF.js, mammoth and Papa
  // Parse bundled in `dist/document-extractor.mjs`.
  // PDF.js loads its decoders of pictures in black and white (CCITT, JBIG2) and JPEG 2000 from
  // files of their own, as a page draws one: copied to `dist/pdfjs/`, with their licences, the
  // process allowed to read the decoders too (src/documents/extraction.ts).
  {
    ...isolatedBundle,
    name: 'document-extractor',
    entry: { 'document-extractor': 'src/documents/extractor.ts' },
    copy: {
      from: [
        'jbig2_nowasm_fallback.js',
        'openjpeg_nowasm_fallback.js',
        'LICENSE_JBIG2',
        'LICENSE_OPENJPEG',
        'LICENSE_PDFJS_JBIG2',
        'LICENSE_PDFJS_OPENJPEG',
      ].map((name) => `node_modules/pdfjs-dist/wasm/${name}`),
      to: 'dist/pdfjs',
      flatten: true,
    },
  },
]);
