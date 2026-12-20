import { fileURLToPath } from 'node:url';

import { build } from 'tsdown';

/**
 * Builds `dist/extractor.mjs` and `dist/document-extractor.mjs` before the tests: the extraction
 * processes run from their bundles, the only file each may read, in the tests as in production.
 */
export default async function buildExtractor(): Promise<void> {
  const root = fileURLToPath(new URL('..', import.meta.url));
  await build({
    cwd: root,
    config: fileURLToPath(new URL('../tsdown.config.ts', import.meta.url)),
    filter: ['extractor', 'document-extractor'],
    logLevel: 'warn',
  });
}
