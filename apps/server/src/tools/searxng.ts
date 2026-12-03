import { withoutHiddenCharacters } from '@murphy/shared';
import { array, object, string, unknown } from 'zod';

import { shortened } from '../text.js';
import { systemTimers, type Timers } from '../timers.js';

/** How long a search may take, answer read included. SearXNG itself waits ~3 s per engine. */
export const SEARCH_TIMEOUT_MS = 10_000;

/** The largest answer read: 20 results weigh about 20 KiB, the rest is margin. */
export const MAX_RESPONSE_BYTES = 1024 * 1024;

/** The most results a search returns, duplicates removed first. */
export const MAX_RESULTS = 8;

/** Limits of the text of a result, in characters: a longer text is cut with an ellipsis. */
export const MAX_TITLE_LENGTH = 200;
export const MAX_SNIPPET_LENGTH = 500;

/** A longer address is skipped, never cut: a cut address would lead elsewhere. */
export const MAX_URL_LENGTH = 2048;

/** A page found by the search, as the model gets it: one-line plain text, bounded. */
export interface SearchResult {
  title: string;
  /** An absolute http or https address, normalized. */
  url: string;
  /** The engine's extract of the page; empty when it gave none. */
  snippet: string;
}

/** Where the search results come from: injected, so that tests never touch the network. */
export interface SearchService {
  /**
   * The results, possibly none. Rejects with a `SearchError`, or with the signal's reason when
   * the signal aborts.
   */
  search(query: string, signal: AbortSignal): Promise<SearchResult[]>;
}

// Not exported: callers name it `SearchError['reason']`, nothing else needs the type.
type SearchFailure = 'unavailable' | 'unreadable';

/** Fixed messages: neither the query, nor the address, nor the answer ever end up in them. */
const FAILURE_MESSAGES: Readonly<Record<SearchFailure, string>> = {
  unavailable: 'Web search unavailable.',
  unreadable: 'Web search answer unreadable.',
};

/**
 * A failed search. `unavailable`: SearXNG cannot be reached, answers an error, takes too long, or
 * finds nothing because its engines are blocked (captcha, access denied). `unreadable`: its
 * answer is too large or is not the JSON expected.
 */
export class SearchError extends Error {
  constructor(readonly reason: SearchFailure) {
    super(FAILURE_MESSAGES[reason]);
    this.name = 'SearchError';
  }
}

// Only the shape Murphy needs. Each result is checked on its own: a malformed one is skipped.
const answerSchema = object({
  results: array(unknown()),
  // Pairs of an engine and its failure ("CAPTCHA", "Suspended: access denied", "timeout"...).
  unresponsive_engines: array(unknown()).optional(),
});

const resultSchema = object({
  url: string(),
  title: string().catch(''),
  content: string().catch(''),
});

/** Control characters and every separator (spaces, line and paragraph separators). */
const SPACING = /[\p{Cc}\p{Z}]+/gu;

/**
 * One line of visible text, as a source's title must be (`isVisibleText`), cut to `max`
 * characters (`shortened`): controls and separators become spaces, and so do the blank fillers;
 * the other hidden characters are removed (`withoutHiddenCharacters`).
 */
function cleanText(text: string, max: number): string {
  const visible = withoutHiddenCharacters(text.replace(SPACING, ' ')).replace(SPACING, ' ');
  return shortened(visible.trim(), max);
}

/**
 * The address normalized by the URL parser, or `null` when it is not a usable web address: http
 * or https, without credentials. Its length is the caller's to bound (`MAX_URL_LENGTH`).
 */
export function webAddress(raw: string): URL | null {
  const url = URL.parse(raw);
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  // Credentials would let an address show one site and lead to another.
  if (url.username !== '' || url.password !== '') return null;
  return url;
}

/** The usable results, in SearXNG's order, without duplicates (anchor ignored), at most `MAX_RESULTS`. */
function toResults(rawResults: unknown[]): SearchResult[] {
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const raw of rawResults) {
    if (results.length === MAX_RESULTS) break;
    const parsed = resultSchema.safeParse(raw);
    if (!parsed.success) continue;
    const url = webAddress(parsed.data.url);
    if (url === null || url.href.length > MAX_URL_LENGTH) continue;
    // On a copy: `hash` reads '' for a bare '#', which `href` still ends with.
    const withoutAnchor = new URL(url);
    withoutAnchor.hash = '';
    if (seen.has(withoutAnchor.href)) continue;
    seen.add(withoutAnchor.href);
    results.push({
      title: cleanText(parsed.data.title, MAX_TITLE_LENGTH) || url.hostname,
      url: url.href,
      snippet: cleanText(parsed.data.content, MAX_SNIPPET_LENGTH),
    });
  }
  return results;
}

/** The body as text, refused past `MAX_RESPONSE_BYTES`: declared or not, it is never all read. */
async function readBody(response: Response): Promise<string> {
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new SearchError('unreadable');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body !== null) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new SearchError('unreadable');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseAnswer(body: string): SearchResult[] {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new SearchError('unreadable');
  }
  const answer = answerSchema.safeParse(json);
  if (!answer.success) throw new SearchError('unreadable');
  const results = toResults(answer.data.results);
  // Nothing found while engines failed: the search did not happen, it did not come back empty.
  if (results.length === 0 && (answer.data.unresponsive_engines?.length ?? 0) > 0) {
    throw new SearchError('unavailable');
  }
  return results;
}

/**
 * The client of the self-hosted SearXNG, at `baseUrl` (from the config, without `/search`).
 * The address is trusted, local or private: the request does not go through the page reader,
 * and a redirect is never followed.
 */
export function createSearxngClient(
  baseUrl: string,
  options: { timers?: Timers } = {},
): SearchService {
  const timers = options.timers ?? systemTimers;
  return {
    async search(query, signal) {
      const url = new URL(`${baseUrl}/search`);
      url.search = new URLSearchParams({ q: query, format: 'json' }).toString();
      const timeout = new AbortController();
      const timer = timers.setTimeout(() => {
        timeout.abort();
      }, SEARCH_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          headers: { accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.any([signal, timeout.signal]),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new SearchError('unavailable');
        }
        return parseAnswer(await readBody(response));
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (error instanceof SearchError) throw error;
        // Network failure, refused redirect, timeout: the original error may hold the address.
        throw new SearchError('unavailable');
      } finally {
        timers.clearTimeout(timer);
      }
    },
  };
}
