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
 * with it. Plain code, without vitest: the e2e server runs outside.
 */
export function fakeSearxng(
  outcome: readonly Readonly<SearchResult>[] | SearchError = FAKE_SEARCH_RESULTS,
): FakeSearxng {
  const queries: string[] = [];
  return {
    queries,
    service: {
      search: (query) => {
        queries.push(query);
        if (outcome instanceof Error) return Promise.reject(outcome);
        return Promise.resolve(outcome.map((result) => ({ ...result })));
      },
    },
  };
}
