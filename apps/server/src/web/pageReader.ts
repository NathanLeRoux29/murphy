// `fetch` and `Agent` from the same undici package: Node's global fetch would not take its Agent.
import { Agent, fetch, type Response } from 'undici';

import { systemTimers, type Timers } from '../timers.js';
import { checkRedirect, checkUrl } from './address.js';
import { readAtMost } from './boundedBody.js';
import { createExtractor, type ExtractionLog, type Extractor } from './extraction.js';
import { AddressRefusedError, guardedConnector, type Network, systemNetwork } from './network.js';
import { cleanText, decodeBody, mediaType } from './pageText.js';

/** How long one page may take, redirects and body included. */
export const PAGE_TIMEOUT_MS = 10_000;

/** The largest body read, counted after decompression. */
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;

/** How many redirects one page may go through, each checked like the first address. */
export const MAX_REDIRECTS = 3;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** No cookie, no credentials: only what a reader of public pages needs to send. */
const HEADERS = {
  'accept-language': 'fr,en;q=0.8',
  'user-agent': 'Mozilla/5.0 (compatible; Murphy)',
};

/** What a page is asked as: HTML, or else plain text. */
const PAGE_ACCEPT = 'text/html,text/plain;q=0.9';

/**
 * Why a page could not be read. Deliberately coarse: no address, status or message of the
 * site gets through.
 */
export type PageFailure =
  /**
   * Not an allowed address: scheme, credentials, port, a local name, an address other than
   * public or a name that resolves to one, or a redirect from https down to http. The tools tell
   * the model nothing more than for `unreachable`: it cannot tell a LAN name from a missing one.
   */
  | 'refused'
  /** The host does not resolve, or the connection failed. */
  | 'unreachable'
  | 'timeout'
  /** The caller's signal aborted. */
  | 'aborted'
  /** A status other than 2xx, or a redirect without a valid location. */
  | 'http-error'
  | 'too-many-redirects'
  /** Neither `text/html` nor `text/plain`. */
  | 'unsupported-type'
  | 'too-large'
  /** No text found in the page. */
  | 'unreadable';

/**
 * A page as the model gets it: text only. `site` is the host the text came from, `url` its
 * address after the redirects, without an anchor; `truncated` says the text was cut at
 * MAX_TEXT_LENGTH.
 */
export interface Page {
  title: string;
  site: string;
  url: string;
  text: string;
  truncated: boolean;
}

export type PageResult = { ok: true; page: Page } | { ok: false; failure: PageFailure };

/** Reads web pages: injected, so that the tools' tests and the e2e server can use a fake. */
export interface PageReader {
  readPage(url: string, signal: AbortSignal): Promise<PageResult>;
}

/** A reading that fails for a reason of its own, which the reader answers as it is. */
export class PageFailureError extends Error {
  constructor(public readonly failure: PageFailure) {
    super(`Page ${failure}`);
    this.name = 'PageFailureError';
  }
}

/** Where a guarded reading runs: the timer of its deadline, and the network it reaches. */
export interface GuardedReadOptions {
  timers?: Timers | undefined;
  network?: Network | undefined;
}

/**
 * What one guarded reading uses: its agent, whose connections only ever reach public addresses
 * (`guardedConnector`), and the signal that abandons it — the caller's, or the deadline.
 */
export interface GuardedReading {
  dispatcher: Agent;
  signal: AbortSignal;
}

/**
 * Runs one reading of the web under the rules of the page reader: public addresses only, checked
 * at each connection, `PAGE_TIMEOUT_MS` all told, every connection closed with the reading. A
 * failure is coarse (`PageFailure`): no address, status or message of the site gets through.
 * Shared by the page reader and the reader of recipes (`web/recipe.ts`).
 */
export async function guardedRead<T>(
  options: GuardedReadOptions,
  signal: AbortSignal,
  work: (reading: GuardedReading) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; failure: PageFailure }> {
  const timers = options.timers ?? systemTimers;
  const network = options.network ?? systemNetwork;
  const timeout = new AbortController();
  const timer = timers.setTimeout(() => {
    timeout.abort();
  }, PAGE_TIMEOUT_MS);
  const abandoned = AbortSignal.any([signal, timeout.signal]);
  // One agent per reading: its connections, kept alive or not, all end with it.
  const dispatcher = new Agent({ connect: guardedConnector(network, abandoned) });
  try {
    return { ok: true, value: await work({ dispatcher, signal: abandoned }) };
  } catch (error) {
    return { ok: false, failure: failureOf(error, signal, timeout.signal) };
  } finally {
    timers.clearTimeout(timer);
    await dispatcher.destroy();
  }
}

/**
 * The page reader. Only public addresses are ever reached: there is no option to allow others.
 * `network` replaces the resolver and the socket, for the tests only; the addresses it resolves
 * are checked all the same. `log` is the server's: a failed extraction process is reported there.
 */
export function createPageReader(options: {
  log: ExtractionLog;
  timers?: Timers;
  network?: Network;
}): PageReader {
  const extractor = createExtractor(options.log);
  return {
    async readPage(url, signal) {
      const result = await guardedRead(options, signal, async (reading) => {
        const { url: read, response } = await fetchFollowing(url, reading, PAGE_ACCEPT);
        return readResponse(read, response, { ...reading, extractor });
      });
      return result.ok ? { ok: true, page: result.value } : result;
    },
  };
}

function failureOf(error: unknown, caller: AbortSignal, timeout: AbortSignal): PageFailure {
  if (error instanceof PageFailureError) return error.failure;
  if (caller.aborted) return 'aborted';
  if (timeout.aborted) return 'timeout';
  return isRefusal(error) ? 'refused' : 'unreachable';
}

/** Whether the error, or one of its causes, is the connector's refusal (fetch wraps it). */
function isRefusal(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof AddressRefusedError) return true;
  }
  return false;
}

/** What reading one page uses: its agent, the extraction, and the signal that abandons it. */
interface Reading extends GuardedReading {
  extractor: Extractor;
}

/**
 * GETs an address, following redirects by hand: each new address is checked again, never from
 * https down to http, `MAX_REDIRECTS` at most. The response of the last one, and its address.
 */
export async function fetchFollowing(
  input: string,
  { dispatcher, signal }: GuardedReading,
  accept: string,
): Promise<{ url: URL; response: Response }> {
  let url = checkUrl(input);
  for (let redirects = 0; ; redirects += 1) {
    if (url === null) throw new PageFailureError('refused');
    const response = await fetch(url, {
      dispatcher,
      redirect: 'manual',
      signal,
      headers: { ...HEADERS, accept },
    });
    if (!REDIRECT_STATUSES.has(response.status)) return { url, response };
    await response.body?.cancel();
    if (redirects === MAX_REDIRECTS) throw new PageFailureError('too-many-redirects');
    const location = response.headers.get('location');
    const next = location === null ? null : URL.parse(location, url);
    if (next === null) throw new PageFailureError('http-error');
    url = checkRedirect(url, next);
  }
}

async function readResponse(url: URL, response: Response, reading: Reading): Promise<Page> {
  const contentType = response.headers.get('content-type') ?? '';
  const type = mediaType(contentType);
  if (!response.ok || (type !== 'text/html' && type !== 'text/plain')) {
    await response.body?.cancel();
    throw new PageFailureError(response.ok ? 'unsupported-type' : 'http-error');
  }
  const body = decodeBody(await readBody(response), contentType);
  const site = url.hostname;
  // On a copy: the anchor of a location never reaches the site, nor the source.
  const read = new URL(url);
  read.hash = '';
  if (type === 'text/plain') {
    const { text, truncated } = cleanText(body);
    if (text === '') throw new PageFailureError('unreadable');
    return { title: '', site, url: read.href, text, truncated };
  }
  const article = await reading.extractor.extractArticle(body, reading.signal);
  if (article === null) throw new PageFailureError('unreadable');
  return { ...article, site, url: read.href };
}

/** The decompressed body, never more than `maxBytes`: the rest is not even read. */
export async function readBody(response: Response, maxBytes = MAX_PAGE_BYTES): Promise<Uint8Array> {
  const bytes = await readAtMost(response.body?.getReader(), maxBytes);
  if (bytes === null) throw new PageFailureError('too-large');
  return bytes;
}
