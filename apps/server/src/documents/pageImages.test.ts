import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';

import { buildPdf } from '../../test/documents.js';
import { drawPages, PAGE_DRAWING_BUDGET_MS } from './pageImages.js';
// Its worker, run in this process.
import './pdf.js';

describe('drawPages', () => {
  it('leaves out the pages not begun within its time', async () => {
    expect(PAGE_DRAWING_BUDGET_MS).toBe(30_000);
    const task = getDocument({ data: new Uint8Array(buildPdf([[], []])), verbosity: 0 });
    try {
      const document = await task.promise;
      expect((await drawPages(document)).map(({ position }) => position)).toEqual([1, 2]);
      expect(await drawPages(document, 0)).toEqual([]);
    } finally {
      await task.destroy();
    }
  });
});
