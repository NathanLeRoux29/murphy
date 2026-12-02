import { fileURLToPath } from 'node:url';

import { build } from 'tsdown';

/**
 * Builds `dist/extractor.mjs` before the tests: the extraction process runs from its bundle,
 * the only file it may read, in the tests as in production.
 */
export default async function buildExtractor(): Promise<void> {
  const root = fileURLToPath(new URL('..', import.meta.url));
  await build({
    cwd: root,
    config: fileURLToPath(new URL('../tsdown.config.ts', import.meta.url)),
    filter: 'extractor',
    logLevel: 'warn',
  });
}
