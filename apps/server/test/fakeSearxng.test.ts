import { describe, expect, it } from 'vitest';

import { MAX_RESULTS, SearchError } from '../src/tools/searxng.js';
import { FAKE_SEARCH_RESULTS, fakeSearxng } from './fakeSearxng.js';

const SIGNAL = new AbortController().signal;

describe('fakeSearxng', () => {
  it('answers the made-up results by default, and records the queries in order', async () => {
    const fake = fakeSearxng();
    expect(await fake.service.search('première', SIGNAL)).toEqual(FAKE_SEARCH_RESULTS);
    expect(await fake.service.search('seconde', SIGNAL)).toEqual(FAKE_SEARCH_RESULTS);
    expect(fake.queries).toEqual(['première', 'seconde']);
  });

  it('only gives made-up http(s) addresses, within the limits of the real client', () => {
    expect(FAKE_SEARCH_RESULTS.length).toBeGreaterThan(1);
    expect(FAKE_SEARCH_RESULTS.length).toBeLessThanOrEqual(MAX_RESULTS);
    for (const { url } of FAKE_SEARCH_RESULTS) {
      expect(new URL(url).hostname).toMatch(/\.test$/);
    }
  });

  it('answers copies: a caller changing them changes neither the next answer nor the default', async () => {
    const fake = fakeSearxng();
    const first = await fake.service.search('recherche', SIGNAL);
    first.pop();
    const [result] = first;
    if (result !== undefined) result.title = 'modifié';
    expect(await fake.service.search('recherche', SIGNAL)).toEqual(FAKE_SEARCH_RESULTS);
    expect(FAKE_SEARCH_RESULTS[0]?.title).not.toBe('modifié');
  });

  it('answers the results it is given, an empty list included', async () => {
    const results = [{ title: 'Seul', url: 'https://seul.exemple.test/', snippet: '' }];
    expect(await fakeSearxng(results).service.search('seul', SIGNAL)).toEqual(results);
    expect(await fakeSearxng([]).service.search('rien', SIGNAL)).toEqual([]);
  });

  it("rejects with the signal's reason once it aborts, like the real client", async () => {
    const fake = fakeSearxng();
    const reason = new Error('réponse interrompue');
    const before = new AbortController();
    before.abort(reason);
    await expect(fake.service.search('avant', before.signal)).rejects.toBe(reason);

    const during = new AbortController();
    const pending = fake.service.search('pendant', during.signal);
    during.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(fake.queries).toEqual(['avant', 'pendant']);
  });

  it('fails the way it is told, and still records the query', async () => {
    const fake = fakeSearxng(new SearchError('unavailable'));
    await expect(fake.service.search('bloquée', SIGNAL)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(fake.queries).toEqual(['bloquée']);
  });
});
