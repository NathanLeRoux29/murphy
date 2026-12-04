import { describe, expect, it } from 'vitest';

import { fakePage, fakePageReader } from './fakePageReader.js';

const SIGNAL = new AbortController().signal;
const URL_A = 'https://recettes.exemple.test/crepes';

describe('fakePageReader', () => {
  it('reads a made-up page by default, and records the addresses in order', async () => {
    const fake = fakePageReader();
    expect(await fake.reader.readPage(URL_A, SIGNAL)).toEqual({ ok: true, page: fakePage(URL_A) });
    expect(await fake.reader.readPage('https://autre.exemple.test/', SIGNAL)).toMatchObject({
      ok: true,
    });
    expect(fake.urls).toEqual([URL_A, 'https://autre.exemple.test/']);
  });

  it('gives a page text that names its address, on the made-up site of the address', () => {
    expect(fakePage(URL_A)).toEqual({
      title: 'Page fictive',
      site: 'recettes.exemple.test',
      url: URL_A,
      text: `Texte fictif de la page ${URL_A}.`,
      truncated: false,
    });
  });

  it('answers what the test decides for each address', async () => {
    const fake = fakePageReader((url) =>
      url === URL_A ? { ok: false, failure: 'timeout' } : { ok: true, page: fakePage(url) },
    );
    expect(await fake.reader.readPage(URL_A, SIGNAL)).toEqual({ ok: false, failure: 'timeout' });
  });

  it('fails as aborted once the signal aborts, as the real reader does', async () => {
    const fake = fakePageReader();
    expect(await fake.reader.readPage(URL_A, AbortSignal.abort())).toEqual({
      ok: false,
      failure: 'aborted',
    });
    const controller = new AbortController();
    const pending = fake.reader.readPage(URL_A, controller.signal);
    controller.abort();
    expect(await pending).toEqual({ ok: false, failure: 'aborted' });
  });

  it('can hold its answers until the test releases them', async () => {
    const fake = fakePageReader();
    fake.hold();
    let settled = false;
    const pending = fake.reader.readPage(URL_A, SIGNAL).then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    fake.release();
    expect(await pending).toEqual({ ok: true, page: fakePage(URL_A) });
  });
});
