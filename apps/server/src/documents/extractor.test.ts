import { describe, expect, it } from 'vitest';

import { answer } from './extractor.js';

describe('answer', () => {
  it('reads the document of a job', async () => {
    expect(await answer({ bytes: new Uint8Array(Buffer.from('Bonjour')), name: 'a.txt' })).toEqual({
      ok: true,
      kind: 'text',
      mediaType: 'text/plain; charset=utf-8',
      parts: [{ position: 1, text: 'Bonjour' }],
    });
  });

  it.each([
    ['nothing', null],
    ['bytes as an array of numbers', { bytes: [1, 2], name: 'a.txt' }],
    ['no name', { bytes: new Uint8Array(1) }],
  ])('finds a message of %s unreadable', async (_case, job) => {
    expect(await answer(job)).toEqual({ ok: false, reason: 'unreadable' });
  });
});
