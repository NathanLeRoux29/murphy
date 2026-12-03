import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closedPortUrl } from '../../test/fakeLlm.js';
import { manualTimers } from '../../test/timers.js';
import { ReplySources } from './sources.js';
import { loadConfig } from '../config.js';
import {
  createSearxngClient,
  MAX_RESPONSE_BYTES,
  MAX_RESULTS,
  MAX_SNIPPET_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_URL_LENGTH,
  SEARCH_TIMEOUT_MS,
  SearchError,
} from './searxng.js';

/**
 * An answer of the fake SearXNG: a JSON body, a raw body, a body in chunks without a declared
 * length, a declared length whose body never ends, a redirect, or nothing at all.
 */
type Answer =
  | { status?: number; json: unknown }
  | { status?: number; raw: string }
  | { chunks: string[]; endless?: true }
  | { declaredLength: number; start: string }
  | { redirect: string }
  | 'hang';

interface SearxngServer {
  url: string;
  answer: Answer;
  /** Every request, in order: its method, its URL, and whether the client gave up on it. */
  requests: { method: string | undefined; url: URL; closed: boolean }[];
  close(): Promise<void>;
}

/** SearXNG on a local server, under the /searxng path: its search API answers `answer`. */
async function startSearxngServer(): Promise<SearxngServer> {
  const fake: SearxngServer = {
    url: '',
    answer: { json: searxngBody([RESULT]) },
    requests: [],
    close: () => Promise.resolve(),
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const request = { method: req.method, url, closed: false };
    fake.requests.push(request);
    res.on('close', () => {
      request.closed = !res.writableFinished;
    });
    respond(
      res,
      url.pathname === '/searxng/search' ? fake.answer : { status: 404, raw: 'not found' },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  fake.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
  return fake;
}

function respond(res: ServerResponse, answer: Answer): void {
  if (answer === 'hang') return;
  if ('redirect' in answer) {
    res.writeHead(302, { location: answer.redirect }).end();
  } else if ('chunks' in answer) {
    // Written before the head is sent: no content-length, the body goes chunked.
    res.writeHead(200, { 'content-type': 'application/json' });
    for (const chunk of answer.chunks) res.write(chunk);
    if (answer.endless !== true) res.end();
  } else if ('declaredLength' in answer) {
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': String(answer.declaredLength),
    });
    res.write(answer.start);
  } else if ('json' in answer) {
    res
      .writeHead(answer.status ?? 200, { 'content-type': 'application/json' })
      .end(JSON.stringify(answer.json));
  } else {
    res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' }).end(answer.raw);
  }
}

/** A result as SearXNG writes it, with the fields Murphy ignores. Made-up site (public repo). */
const RESULT = {
  template: 'default.html',
  title: 'Recette fictive des crêpes',
  content: 'Mélanger la farine et les œufs.',
  url: 'https://exemple.test/crepes',
  img_src: '',
  thumbnail: '',
  publishedDate: null,
  engine: 'yahoo',
  engines: ['yahoo', 'yandex'],
  positions: [1, 2],
  score: 2,
  category: 'general',
  parsed_url: ['https', 'exemple.test', '/crepes', '', '', ''],
};

/** A SearXNG JSON answer: the results, and the engines that failed with their reason. */
function searxngBody(results: unknown[], unresponsive: [string, string][] = []) {
  return {
    query: 'crêpes',
    number_of_results: 0,
    results,
    answers: [],
    corrections: [],
    infoboxes: [],
    suggestions: [],
    unresponsive_engines: unresponsive,
  };
}

function result(fields: Record<string, unknown>) {
  return { ...RESULT, ...fields };
}

const QUERY = 'recette crêpes secrète';
const SIGNAL = new AbortController().signal;

let fake: SearxngServer;

beforeEach(async () => {
  fake = await startSearxngServer();
});

afterEach(async () => {
  await fake.close();
});

function client(options?: Parameters<typeof createSearxngClient>[1]) {
  return createSearxngClient(`${fake.url}/searxng`, options);
}

/** The failure of a search that must fail. */
async function failure(pending: Promise<unknown>): Promise<SearchError> {
  const error = await pending.then(
    () => {
      throw new Error('the search succeeded');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SearchError);
  return error as SearchError;
}

/** Whether `pending` settles before the loop's next turn; it is never left unhandled. */
function settledWithinATurn(pending: Promise<unknown>): Promise<boolean> {
  const settled = pending.then(
    () => true,
    () => true,
  );
  const turn = new Promise<boolean>((resolve) => {
    setImmediate(() => {
      resolve(false);
    });
  });
  return Promise.race([settled, turn]);
}

describe('createSearxngClient', () => {
  it('asks the JSON search API with a GET, and returns title, address and snippet', async () => {
    expect(await client().search(QUERY, SIGNAL)).toEqual([
      {
        title: 'Recette fictive des crêpes',
        url: 'https://exemple.test/crepes',
        snippet: 'Mélanger la farine et les œufs.',
      },
    ]);
    expect(fake.requests).toHaveLength(1);
    const [request] = fake.requests;
    expect(request?.method).toBe('GET');
    expect(request?.url.pathname).toBe('/searxng/search');
    expect(Object.fromEntries(request?.url.searchParams ?? [])).toEqual({
      q: QUERY,
      format: 'json',
    });
  });

  it('sends the query as a single encoded parameter', async () => {
    await client().search('crêpes & gaufres?format=html#é', SIGNAL);
    const params = fake.requests[0]?.url.searchParams;
    expect(params?.getAll('q')).toEqual(['crêpes & gaufres?format=html#é']);
    expect(params?.getAll('format')).toEqual(['json']);
  });

  it('keeps only http and https addresses', async () => {
    fake.answer = {
      json: searxngBody([
        result({ url: 'javascript:alert(1)' }),
        result({ url: 'ftp://exemple.test/fichier' }),
        result({ url: 'data:text/html,bonjour' }),
        result({ url: 'mailto:personne@exemple.test' }),
        result({ url: 'file:///etc/passwd' }),
        result({ url: '/chemin/relatif' }),
        result({ url: 'pas une adresse' }),
        result({ url: 'http://exemple.test/http' }),
        result({ url: 'https://exemple.test/https' }),
      ]),
    };
    expect((await client().search(QUERY, SIGNAL)).map((r) => r.url)).toEqual([
      'http://exemple.test/http',
      'https://exemple.test/https',
    ]);
  });

  it('skips the addresses with credentials, which show one site and lead to another', async () => {
    fake.answer = {
      json: searxngBody([
        result({ url: 'https://exemple.test@piege.test/' }),
        // Assembled at run time, so the secret scanner does not take the fake password for a real one.
        result({ url: ['https://nom', 'secret@exemple.test/'].join(':') }),
        result({ url: 'https://exemple.test/garde' }),
      ]),
    };
    expect((await client().search(QUERY, SIGNAL)).map((r) => r.url)).toEqual([
      'https://exemple.test/garde',
    ]);
  });

  it('skips the results without a usable address', async () => {
    fake.answer = {
      json: searxngBody([
        'pas un objet',
        null,
        result({ url: undefined }),
        result({ url: null }),
        result({ url: 42 }),
        result({ url: `https://exemple.test/${'a'.repeat(MAX_URL_LENGTH)}` }),
        result({ url: 'https://exemple.test/garde' }),
      ]),
    };
    expect((await client().search(QUERY, SIGNAL)).map((r) => r.url)).toEqual([
      'https://exemple.test/garde',
    ]);
  });

  it('accepts an address of exactly the length limit', async () => {
    const prefix = 'https://exemple.test/';
    const url = `${prefix}${'a'.repeat(MAX_URL_LENGTH - prefix.length)}`;
    expect(url).toHaveLength(MAX_URL_LENGTH);
    fake.answer = { json: searxngBody([result({ url })]) };
    expect((await client().search(QUERY, SIGNAL)).map((r) => r.url)).toEqual([url]);
  });

  it('removes the duplicates, comparing normalized addresses, and keeps the first', async () => {
    fake.answer = {
      json: searxngBody([
        result({ url: 'https://Exemple.TEST/page', title: 'Premier' }),
        result({ url: 'https://exemple.test:443/page', title: 'Port explicite' }),
        result({ url: 'https://exemple.test/./a/../page', title: 'Chemin détourné' }),
        result({ url: 'https://exemple.test/page#section', title: 'Avec ancre' }),
        result({ url: 'https://exemple.test/page#', title: 'Ancre vide' }),
        result({ url: 'http://exemple.test/page', title: 'Autre protocole' }),
        result({ url: 'https://exemple.test/page?x=1', title: 'Autre requête' }),
      ]),
    };
    expect(await client().search(QUERY, SIGNAL)).toEqual([
      { title: 'Premier', url: 'https://exemple.test/page', snippet: RESULT.content },
      { title: 'Autre protocole', url: 'http://exemple.test/page', snippet: RESULT.content },
      { title: 'Autre requête', url: 'https://exemple.test/page?x=1', snippet: RESULT.content },
    ]);
  });

  it(`returns at most ${String(MAX_RESULTS)} results, the first ones, after the duplicates`, async () => {
    const urls = Array.from({ length: 12 }, (_, i) => `https://exemple.test/${String(i)}`);
    fake.answer = {
      json: searxngBody([
        result({ url: urls[0] }),
        result({ url: urls[0] }),
        ...urls.slice(1).map((url) => result({ url })),
      ]),
    };
    expect(MAX_RESULTS).toBe(8);
    expect((await client().search(QUERY, SIGNAL)).map((r) => r.url)).toEqual(
      urls.slice(0, MAX_RESULTS),
    );
  });

  it('removes control and bidi characters, and folds the white space', async () => {
    fake.answer = {
      json: searxngBody([
        result({
          title: '  Titre\u202e inversé\u200b\u0007\n\tsur\u2028deux   lignes ',
          content: 'Extrait\r\navec\u2066 isolat\u2069\u0000 et espace\ufeff ',
        }),
      ]),
    };
    expect(await client().search(QUERY, SIGNAL)).toEqual([
      {
        title: 'Titre inversé sur deux lignes',
        url: RESULT.url,
        snippet: 'Extrait avec isolat et espace',
      },
    ]);
  });

  it('removes every character the sources refuse: a result whose title holds them stays numbered', async () => {
    fake.answer = {
      json: searxngBody([
        result({
          title: '\u2800\u2800 Coeur\uFE0E de \u3164Paris\u{E0100}',
          content: 'Extrait\u2800fictif\u034F',
        }),
      ]),
    };
    const [found] = await client().search(QUERY, SIGNAL);
    expect(found).toEqual({ title: 'Coeur de Paris', url: RESULT.url, snippet: 'Extrait fictif' });
    const sources = new ReplySources();
    const site = 'exemple.test';
    expect(sources.addSearchResult({ url: RESULT.url, title: found?.title ?? '', site })).toBe(1);
  });

  it('cuts the long title and snippet, with an ellipsis', async () => {
    fake.answer = {
      json: searxngBody([
        result({ title: 'T'.repeat(MAX_TITLE_LENGTH + 1), content: 'S'.repeat(5000) }),
      ]),
    };
    const [found] = await client().search(QUERY, SIGNAL);
    expect(found?.title).toBe(`${'T'.repeat(MAX_TITLE_LENGTH - 1)}…`);
    expect(found?.snippet).toBe(`${'S'.repeat(MAX_SNIPPET_LENGTH - 1)}…`);
  });

  it('keeps a title and a snippet of exactly the limit, and never splits a character', async () => {
    const emoji = '😀';
    fake.answer = {
      json: searxngBody([
        result({ title: 'T'.repeat(MAX_TITLE_LENGTH), content: emoji.repeat(MAX_SNIPPET_LENGTH) }),
        result({
          url: 'https://exemple.test/autre',
          title: emoji.repeat(MAX_TITLE_LENGTH + 1),
          content: '',
        }),
      ]),
    };
    const [exact, cut] = await client().search(QUERY, SIGNAL);
    expect(exact?.title).toBe('T'.repeat(MAX_TITLE_LENGTH));
    expect(exact?.snippet).toBe(emoji.repeat(MAX_SNIPPET_LENGTH));
    expect(cut?.title).toBe(`${emoji.repeat(MAX_TITLE_LENGTH - 1)}…`);
  });

  it('never splits a letter from its combining accent when it cuts', async () => {
    const accented = 'e\u0301';
    fake.answer = { json: searxngBody([result({ title: accented.repeat(MAX_TITLE_LENGTH) })]) };
    const [found] = await client().search(QUERY, SIGNAL);
    // Whole letters only: the one the limit cuts in half is left out.
    expect(found?.title).toBe(`${accented.repeat((MAX_TITLE_LENGTH - 2) / 2)}…`);
  });

  it('names a result without title after its site, and leaves its missing snippet empty', async () => {
    fake.answer = {
      json: searxngBody([
        result({ url: 'https://sans-titre.exemple.test/a', title: undefined, content: undefined }),
        result({ url: 'https://vide.exemple.test/b', title: ' \u200b ', content: null }),
        result({ url: 'https://nombre.exemple.test/c', title: 42, content: 42 }),
      ]),
    };
    expect(await client().search(QUERY, SIGNAL)).toEqual([
      { title: 'sans-titre.exemple.test', url: 'https://sans-titre.exemple.test/a', snippet: '' },
      { title: 'vide.exemple.test', url: 'https://vide.exemple.test/b', snippet: '' },
      { title: 'nombre.exemple.test', url: 'https://nombre.exemple.test/c', snippet: '' },
    ]);
  });

  it('answers an empty list when nothing is found and no engine failed', async () => {
    fake.answer = { json: searxngBody([]) };
    expect(await client().search(QUERY, SIGNAL)).toEqual([]);
    fake.answer = { json: { results: [] } };
    expect(await client().search(QUERY, SIGNAL)).toEqual([]);
  });

  it('keeps the results found while some engines failed', async () => {
    fake.answer = { json: searxngBody([RESULT], [['yandex', 'CAPTCHA']]) };
    expect(await client().search(QUERY, SIGNAL)).toHaveLength(1);
  });

  it.each<[string, [string, string][]]>([
    ['a captcha', [['yahoo', 'CAPTCHA']]],
    [
      'two blocked engines',
      [
        ['yahoo', 'Suspended: access denied'],
        ['yandex', 'CAPTCHA'],
      ],
    ],
  ])('fails as unavailable when nothing is found and %s', async (_case, unresponsive) => {
    fake.answer = { json: searxngBody([], unresponsive) };
    expect((await failure(client().search(QUERY, SIGNAL))).reason).toBe('unavailable');
  });

  it('fails as unavailable when no usable result is left and an engine failed', async () => {
    fake.answer = {
      json: searxngBody([result({ url: 'javascript:alert(1)' })], [['yahoo', 'timeout']]),
    };
    expect((await failure(client().search(QUERY, SIGNAL))).reason).toBe('unavailable');
  });

  it.each([
    ['an HTTP 500', { status: 500, json: searxngBody([RESULT]) }],
    ['an HTTP 403 (JSON output turned off)', { status: 403, raw: 'Forbidden' }],
    ['an HTTP 429', { status: 429, json: searxngBody([RESULT]) }],
  ] as const)('fails as unavailable on %s', async (_case, answer) => {
    fake.answer = answer;
    expect((await failure(client().search(QUERY, SIGNAL))).reason).toBe('unavailable');
  });

  it('fails as unavailable when the instance cannot be reached', async () => {
    const pending = createSearxngClient(await closedPortUrl()).search(QUERY, SIGNAL);
    expect((await failure(pending)).reason).toBe('unavailable');
  });

  it('never follows a redirect', async () => {
    fake.answer = { redirect: `${fake.url}/searxng/search?q=autre&format=json` };
    expect((await failure(client().search(QUERY, SIGNAL))).reason).toBe('unavailable');
    expect(fake.requests).toHaveLength(1);
  });

  it.each([
    ['a body that is not JSON', { raw: '<html>' }],
    ['a truncated body', { raw: '{"results":' }],
    ['an empty body', { raw: '' }],
    ['an answer without body (HTTP 204)', { status: 204, raw: '' }],
    ['a JSON array', { json: [RESULT] }],
    ['an answer without results', { json: { query: 'crêpes' } }],
    ['results that are not a list', { json: { results: RESULT } }],
    ['failed engines that are not a list', { json: { results: [], unresponsive_engines: 'non' } }],
  ] as const)('fails as unreadable on %s', async (_case, answer) => {
    fake.answer = answer;
    expect((await failure(client().search(QUERY, SIGNAL))).reason).toBe('unreadable');
  });

  it('never puts the query, the address or the answer in its failures', async () => {
    fake.answer = { status: 500, raw: `erreur pour ${QUERY}` };
    const unavailable = await failure(client().search(QUERY, SIGNAL));
    fake.answer = { raw: `pas du JSON ${QUERY}` };
    const unreadable = await failure(client().search(QUERY, SIGNAL));
    for (const error of [unavailable, unreadable]) {
      const shown = `${error.message} ${error.stack ?? ''} ${JSON.stringify(error)}`;
      expect(shown).not.toContain('crêpes');
      expect(shown).not.toContain(encodeURIComponent('crêpes'));
      expect(shown).not.toContain('127.0.0.1');
      expect(error.cause).toBeUndefined();
    }
  });

  /** A valid SearXNG answer of exactly `bytes` bytes, padded with spaces before the end. */
  function answerOfSize(bytes: number): string {
    const json = JSON.stringify(searxngBody([RESULT]));
    return `${json.slice(0, -1)}${' '.repeat(bytes - Buffer.byteLength(json))}}`;
  }

  it('reads an answer of exactly the size limit', async () => {
    const body = answerOfSize(MAX_RESPONSE_BYTES);
    expect(Buffer.byteLength(body)).toBe(MAX_RESPONSE_BYTES);
    fake.answer = { chunks: [body.slice(0, 1000), body.slice(1000)] };
    expect(await client().search(QUERY, SIGNAL)).toHaveLength(1);
  });

  it('fails as unreadable on an answer that grows past the size limit', async () => {
    const body = answerOfSize(MAX_RESPONSE_BYTES + 1);
    // The body never ends: only the client giving up closes the request.
    fake.answer = { chunks: [body.slice(0, 1000), body.slice(1000)], endless: true };
    expect((await failure(client().search(QUERY, SIGNAL))).reason).toBe('unreadable');
    await vi.waitFor(() => {
      expect(fake.requests[0]?.closed).toBe(true);
    });
  });

  it('fails at once on an answer declared larger than the limit, without reading it', async () => {
    fake.answer = { declaredLength: MAX_RESPONSE_BYTES + 1, start: '{' };
    expect((await failure(client().search(QUERY, SIGNAL))).reason).toBe('unreadable');
    await vi.waitFor(() => {
      expect(fake.requests[0]?.closed).toBe(true);
    });
  });

  it("cancels the request when the reply's signal aborts, and rejects with its reason", async () => {
    fake.answer = 'hang';
    const controller = new AbortController();
    const pending = client().search(QUERY, controller.signal);
    await vi.waitFor(() => {
      expect(fake.requests).toHaveLength(1);
    });
    const reason = new Error('réponse interrompue');
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    await vi.waitFor(() => {
      expect(fake.requests[0]?.closed).toBe(true);
    });
  });

  it('gives up as unavailable after its timeout, waiting for the answer', async () => {
    fake.answer = 'hang';
    const timers = manualTimers();
    const pending = client({ timers }).search(QUERY, SIGNAL);
    await vi.waitFor(() => {
      expect(fake.requests).toHaveLength(1);
    });
    timers.advance(SEARCH_TIMEOUT_MS - 1);
    // A turn of the loop, so that an early abort would have settled the search by now.
    expect(await settledWithinATurn(pending)).toBe(false);
    expect(fake.requests[0]?.closed).toBe(false);
    timers.advance(1);
    expect((await failure(pending)).reason).toBe('unavailable');
    await vi.waitFor(() => {
      expect(fake.requests[0]?.closed).toBe(true);
    });
  });

  it('gives up as unavailable after its timeout, reading a body that never ends', async () => {
    fake.answer = { chunks: ['{"results":['], endless: true };
    const timers = manualTimers();
    const pending = client({ timers }).search(QUERY, SIGNAL);
    await vi.waitFor(() => {
      expect(fake.requests).toHaveLength(1);
    });
    timers.advance(SEARCH_TIMEOUT_MS);
    expect((await failure(pending)).reason).toBe('unavailable');
    await vi.waitFor(() => {
      expect(fake.requests[0]?.closed).toBe(true);
    });
  });

  it('gives up well before a reply is abandoned as silent, with the default settings', () => {
    // No chunk comes while a tool runs: the reply's idle timer must not fire before the search.
    const { idleTimeoutMs } = loadConfig({
      LLM_BASE_URL: 'https://exemple.test/v1',
      LLM_API_KEY: 'cle-factice',
      LLM_MODEL: 'modele-factice',
      ACCESS_TOKEN: 'a'.repeat(16),
    }).llm;
    expect(SEARCH_TIMEOUT_MS * 2).toBeLessThanOrEqual(idleTimeoutMs);
  });

  it('clears its timer, whatever the outcome', async () => {
    const timers = manualTimers();
    await client({ timers }).search(QUERY, SIGNAL);
    expect(timers.pending()).toBe(0);
    fake.answer = { status: 500, json: {} };
    await failure(client({ timers }).search(QUERY, SIGNAL));
    expect(timers.pending()).toBe(0);
    fake.answer = { raw: '<html>' };
    await failure(client({ timers }).search(QUERY, SIGNAL));
    expect(timers.pending()).toBe(0);
  });
});
