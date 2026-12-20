import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// `pnpm e2e:serve`, the server of the mobile flows, runs from the sources (tsx): the documents are
// read by a process that runs from its bundle, `dist/document-extractor.mjs`, which only the tests
// build (test/buildExtractor.ts). The CI job of the flows builds nothing else: without the bundle,
// every document sent by a flow would be refused as « trop complexe ».

const packageJson = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'),
) as { scripts: Record<string, string> };

describe('pnpm e2e:serve', () => {
  it('builds the bundle of the document extraction before it starts the server', () => {
    expect(packageJson.scripts['e2e:serve']).toMatch(
      /^tsdown -F document-extractor -l warn && tsx scripts\/e2e-serve\.ts$/,
    );
  });
});
