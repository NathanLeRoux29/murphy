import type { ReadableStream } from 'node:stream/web';

// `fetch` and `Agent` from the same undici package: Node's global fetch would not take its Agent.
import { Agent, fetch, type Response } from 'undici';

import { systemTimers, type Timers } from '../timers.js';
import { checkRedirect, checkUrl } from './address.js';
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
  accept: 'text/html,text/plain;q=0.9',
  'accept-language': 'fr,en;q=0.8',
  'user-agent': 'Mozilla/5.0 (compatible; Murphy)',
};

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
 * A page as the model gets it: text only. `site` is the host the text came from; `truncated`
 * says the text was cut at MAX_TEXT_LENGTH.
 */
export interface Page {
  title: string;
  site: string;
  text: string;
  truncated: boolean;
}

export type PageResult = { ok: true; page: Page } | { ok: false; failure: PageFailure };

/** Reads web pages: injected, so that the tools' tests and the e2e server can use a fake. */
export interface PageReader {
  readPage(url: string, signal: AbortSignal): Promise<PageResult>;
}

class PageFailureError extends Error {
  constructor(public readonly failure: PageFailure) {
    super(`Page ${failure}`);
    this.name = 'PageFailureError';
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
  const timers = options.timers ?? systemTimers;
  const network = options.network ?? systemNetwork;
  const extractor = createExtractor(options.log);
  return {
    async readPage(url, signal) {
      const timeout = new AbortController();
      const timer = timers.setTimeout(() => {
        timeout.abort();
      }, PAGE_TIMEOUT_MS);
      const abandoned = AbortSignal.any([signal, timeout.signal]);
      // One agent per page: its connections, kept alive or not, all end with the page.
      const dispatcher = new Agent({ connect: guardedConnector(network, abandoned) });
      try {
        const page = await read(url, { dispatcher, extractor, signal: abandoned });
        return { ok: true, page };
      } catch (error) {
        return { ok: false, failure: failureOf(error, signal, timeout.signal) };
      } finally {
        timers.clearTimeout(timer);
        await dispatcher.destroy();
      }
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
interface Reading {
  dispatcher: Agent;
  extractor: Extractor;
  signal: AbortSignal;
}

/** GETs the page, following redirects by hand: each new address is checked again. */
async function read(input: string, reading: Reading): Promise<Page> {
  const { dispatcher, signal } = reading;
  let url = checkUrl(input);
  for (let redirects = 0; ; redirects += 1) {
    if (url === null) throw new PageFailureError('refused');
    const response = await fetch(url, { dispatcher, redirect: 'manual', signal, headers: HEADERS });
    if (!REDIRECT_STATUSES.has(response.status)) return readResponse(url, response, reading);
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
  if (type === 'text/plain') {
    const { text, truncated } = cleanText(body);
    if (text === '') throw new PageFailureError('unreadable');
    return { title: '', site, text, truncated };
  }
  const article = await reading.extractor.extractArticle(body, reading.signal);
  if (article === null) throw new PageFailureError('unreadable');
  return { ...article, site };
}

/** The decompressed body, never more than `MAX_PAGE_BYTES`: the rest is not even read. */
async function readBody(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body !== null) {
    // undici types its body without a chunk type: fetch yields bytes.
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PAGE_BYTES) {
        await reader.cancel();
        throw new PageFailureError('too-large');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks, size);
}
