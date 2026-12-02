import type { SearchError, SearchResult, SearchService } from '../src/tools/searxng.js';

/** The results of the fake search, made-up sites included: never a real one (public repo). */
export const FAKE_SEARCH_RESULTS: readonly Readonly<SearchResult>[] = Object.freeze([
  Object.freeze({
    title: 'Recette fictive des crêpes',
    url: 'https://recettes.exemple.test/crepes',
    snippet: 'Mélanger la farine, les œufs et le lait, puis laisser reposer une heure.',
  }),
  Object.freeze({
    title: 'Les crêpes de Villefictive',
    url: 'https://villefictive.exemple.test/crepes',
    snippet: 'La spécialité de Villefictive se mange avec du beurre salé.',
  }),
]);

export interface FakeSearxng {
  service: SearchService;
  /** The queries asked for, in order. */
  queries: string[];
}

/**
 * A search service without network, for every server the tests and the end-to-end flows start:
 * SearXNG and its engines are never reached from them. It answers copies of `outcome`, or fails
 * with it; like the real client, it rejects with the signal's reason once the signal aborts.
 * Plain code, without vitest: the e2e server runs outside.
 */
export function fakeSearxng(
  outcome: readonly Readonly<SearchResult>[] | SearchError = FAKE_SEARCH_RESULTS,
): FakeSearxng {
  const queries: string[] = [];
  return {
    queries,
    service: {
      search: (query, signal) => {
        queries.push(query);
        return new Promise((resolve, reject) => {
          const abort = (): void => {
            reject(signal.reason as Error);
          };
          if (signal.aborted) {
            abort();
            return;
          }
          signal.addEventListener('abort', abort, { once: true });
          // The answer comes on the next turn of the loop, as a real one would: never synchronously.
          setImmediate(() => {
            signal.removeEventListener('abort', abort);
            if (outcome instanceof Error) reject(outcome);
            else resolve(outcome.map((result) => ({ ...result })));
          });
        });
      },
    },
  };
}
