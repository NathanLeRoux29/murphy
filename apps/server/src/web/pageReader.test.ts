import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type AddressInfo, isIP } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { articlePage, nestedPage, PARAGRAPH } from '../../test/pages.js';
import { manualTimers } from '../../test/timers.js';
import { ReplySources } from '../tools/sources.js';
import { withCredentials } from '../../test/urls.js';
import type { ResolvedAddress } from './address.js';
import { type Network, systemNetwork } from './network.js';
import {
  createPageReader,
  MAX_PAGE_BYTES,
  MAX_REDIRECTS,
  PAGE_TIMEOUT_MS,
  type Page,
  type PageFailure,
  type PageReader,
  type PageResult,
} from './pageReader.js';
import { MAX_ELEMENTS } from './extraction.js';
import { MAX_TEXT_LENGTH } from './pageText.js';

const PUBLIC: ResolvedAddress = { address: '93.184.215.14', family: 4 };
const OTHER_PUBLIC: ResolvedAddress = { address: '93.184.216.34', family: 4 };
const PRIVATE: ResolvedAddress = { address: '192.168.1.10', family: 4 };

/** What the fake resolver answers: only public addresses, except for the hosts that test it. */
const HOSTS: Readonly<Record<string, readonly ResolvedAddress[]>> = {
  'page.test': [PUBLIC],
  'other.test': [OTHER_PUBLIC],
  'down.test': [OTHER_PUBLIC],
  'mixed.test': [PUBLIC, PRIVATE, OTHER_PUBLIC],
  'private.test': [PRIVATE],
};

const ARTICLE = `<!doctype html><html><head><title>Le titre</title></head><body>
<nav><a href="/">Accueil</a></nav><article><h1>Le titre</h1><p>${PARAGRAPH.repeat(8)}</p>
<p>Fin de l’article.</p></article></body></html>`;

/** The server's log: the reader reports there an extraction process that failed. */
const LOG = { warn: vi.fn() };

type Route = (req: IncomingMessage, res: ServerResponse) => void;

interface RecordedRequest {
  host: string | undefined;
  path: string | undefined;
  method: string | undefined;
  headers: IncomingMessage['headers'];
  /** The whole response was handed to the socket. */
  served: boolean;
  /** The client went away before the end of the response. */
  closed: boolean;
}

interface LocalNetwork extends Network {
  resolve: Mock<Network['resolve']>;
  open: Mock<Network['open']>;
}

let server: Server;
let routes: Map<string, Route>;
let requests: RecordedRequest[];
let network: LocalNetwork;
let reader: PageReader;

const SIGNAL = new AbortController().signal;

/**
 * The real resolution and connection, with two differences only: names resolve from HOSTS,
 * and the socket goes to the local server on `port` instead of the checked public address.
 */
function localNetwork(port: number): LocalNetwork {
  return {
    resolve: vi.fn<Network['resolve']>((hostname) => {
      const addresses = HOSTS[hostname];
      return addresses === undefined
        ? Promise.reject(new Error('ENOTFOUND'))
        : Promise.resolve(addresses);
    }),
    open: vi.fn<Network['open']>((_addresses, options, callback) => {
      // `down.test` goes to a closed port: the connection fails.
      const target = options.hostname === 'down.test' ? '1' : String(port);
      // Node never looks an address up: an address host is replaced, a name is pinned.
      const hostname = isIP(options.hostname) === 0 ? options.hostname : '127.0.0.1';
      systemNetwork.open(
        [{ address: '127.0.0.1', family: 4 }],
        { ...options, hostname, port: target },
        callback,
      );
    }),
  };
}

/** Every host is served by the one local server: routes are keyed by host and path. */
function route(url: string, handler: Route): void {
  const { host, pathname, search } = new URL(url);
  routes.set(`${host}${pathname}${search}`, handler);
}

const serve =
  (body: string | Uint8Array, contentType = 'text/html; charset=utf-8'): Route =>
  (_req, res) => {
    res.writeHead(200, { 'content-type': contentType }).end(body);
  };

const redirect =
  (location: string, status = 302, headers: Record<string, string> = {}): Route =>
  (_req, res) => {
    res.writeHead(status, { location, ...headers }).end();
  };

/** A response that starts, then stops coming. */
const stalled: Route = (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.write('début');
};

/** Resolves once the server has received `count` requests. */
async function requestsReceived(count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(requests.length).toBeGreaterThanOrEqual(count);
  });
}

beforeEach(async () => {
  routes = new Map();
  requests = [];
  server = createServer((req, res) => {
    const request: RecordedRequest = {
      host: req.headers.host,
      path: req.url,
      method: req.method,
      headers: req.headers,
      served: false,
      closed: false,
    };
    requests.push(request);
    res.on('finish', () => {
      request.served = true;
    });
    res.on('close', () => {
      request.closed = !res.writableFinished;
    });
    const handler = routes.get(`${req.headers.host ?? ''}${req.url ?? ''}`);
    if (handler === undefined) res.writeHead(404).end();
    else handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  network = localNetwork((server.address() as AddressInfo).port);
  reader = createPageReader({ log: LOG, network });
});

afterEach(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => {
      resolve();
    });
  });
});

function failure(result: PageResult): PageFailure | 'ok' {
  return result.ok ? 'ok' : result.failure;
}

describe('limits', () => {
  it('has fixed values', () => {
    expect(PAGE_TIMEOUT_MS).toBe(10_000);
    expect(MAX_PAGE_BYTES).toBe(2 * 1024 * 1024);
    expect(MAX_REDIRECTS).toBe(3);
  });
});

describe('readPage', () => {
  it('reads the article of a page: its title, its site and its text', async () => {
    route('http://page.test/article?id=1', serve(ARTICLE));
    const result = await reader.readPage('http://page.test/article?id=1', SIGNAL);
    expect(result).toEqual({
      ok: true,
      page: {
        title: 'Le titre',
        site: 'page.test',
        text: expect.stringContaining('Fin de l’article.') as unknown,
        truncated: false,
      },
    });
    expect(result.ok && result.page.text).not.toContain('Accueil');
  });

  it('reads a page whose title holds VS15 or blank Braille: the reply numbers it', async () => {
    route(
      'http://page.test/',
      serve(
        `<!doctype html><title>\u2800\u2800 Coeur \u2764\uFE0E de Paris</title><p>${PARAGRAPH.repeat(8)}</p>`,
      ),
    );
    const result = await reader.readPage('http://page.test/', SIGNAL);
    expect(result.ok && result.page.title).toBe('Coeur \u2764 de Paris');
    const sources = new ReplySources();
    const title = result.ok ? result.page.title : '';
    expect(sources.addPage({ url: 'http://page.test/', title, site: 'page.test' })).toBe(1);
  });

  it('reads a page without <html> nor <body>, as a browser would', async () => {
    route(
      'http://page.test/',
      serve(`<!doctype html><title>Court</title><p>${PARAGRAPH.repeat(8)}</p>`),
    );
    const result = await reader.readPage('http://page.test/', SIGNAL);
    expect(result.ok && result.page.title).toBe('Court');
    expect(result.ok && result.page.text).toBe(PARAGRAPH.repeat(8).trim());
  });

  it('connects only to the address it checked, resolved once', async () => {
    route('http://page.test/', serve(ARTICLE));
    await reader.readPage('http://page.test/', SIGNAL);
    expect(network.resolve).toHaveBeenCalledTimes(1);
    expect(network.resolve.mock.calls[0]?.[0]).toBe('page.test');
    expect(network.open).toHaveBeenCalledTimes(1);
    expect(network.open.mock.calls[0]?.[0]).toEqual([PUBLIC]);
    // The name is kept for the Host header and TLS.
    expect(network.open.mock.calls[0]?.[1]).toMatchObject({ hostname: 'page.test' });
  });

  it('sends a bare GET: no cookie, no credentials', async () => {
    route('http://page.test/', serve(ARTICLE));
    await reader.readPage('http://page.test/', SIGNAL);
    const [request] = requests;
    expect(request?.method).toBe('GET');
    expect(request?.host).toBe('page.test');
    expect(request?.headers).not.toHaveProperty('cookie');
    expect(request?.headers).not.toHaveProperty('authorization');
    expect(request?.headers).not.toHaveProperty('proxy-authorization');
    expect(request?.headers['user-agent']).toMatch(/Murphy/);
  });

  it.each([
    ['an IPv4 address', 'http://93.184.215.14/', '93.184.215.14', PUBLIC],
    [
      'an IPv6 address',
      'http://[2606:4700:4700::1111]/',
      '[2606:4700:4700::1111]',
      { address: '2606:4700:4700::1111', family: 6 },
    ],
  ])('reads a page at %s, checked without resolving it', async (_case, url, host, address) => {
    route(`http://${host}/`, serve(ARTICLE));
    const result = await reader.readPage(url, SIGNAL);
    expect(result.ok && result.page.site).toBe(host);
    expect(network.resolve).not.toHaveBeenCalled();
    expect(network.open.mock.calls[0]?.[0]).toEqual([address]);
  });

  it('reads plain text as is, without a title', async () => {
    route(
      'http://page.test/notes.txt',
      serve('  Première ligne\n\n\n\nSeconde ligne  ', 'text/plain'),
    );
    const page: Page = {
      title: '',
      site: 'page.test',
      text: 'Première ligne\n\nSeconde ligne',
      truncated: false,
    };
    expect(await reader.readPage('http://page.test/notes.txt', SIGNAL)).toEqual({ ok: true, page });
  });

  it('decodes the page in the charset it declares', async () => {
    route(
      'http://page.test/',
      serve(Buffer.from('café', 'latin1'), 'text/plain; charset=windows-1252'),
    );
    const result = await reader.readPage('http://page.test/', SIGNAL);
    expect(result.ok && result.page.text).toBe('café');
  });

  it('follows a byte order mark before the declared charset', async () => {
    const body = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('café')]);
    route('http://page.test/', serve(body, 'text/plain; charset=windows-1252'));
    const result = await reader.readPage('http://page.test/', SIGNAL);
    expect(result.ok && result.page.text).toBe('café');
  });

  it('reads a page whose meta tag says UTF-16 as UTF-8', async () => {
    const page = ARTICLE.replace('<head>', '<head><meta charset="utf-16">').replace(
      'Fin de',
      'Café, fin de',
    );
    route('http://page.test/', serve(Buffer.from(page), 'text/html'));
    const result = await reader.readPage('http://page.test/', SIGNAL);
    expect(result.ok && result.page.text).toContain('Café, fin de');
  });

  it('reads a page without a declared charset as Windows-1252 when it is not UTF-8', async () => {
    route(
      'http://page.test/',
      serve(Buffer.from(ARTICLE.replace('Fin de', 'Café, fin de'), 'latin1'), 'text/html'),
    );
    const result = await reader.readPage('http://page.test/', SIGNAL);
    expect(result.ok && result.page.text).toContain('Café, fin de');
  });

  it('accepts a content type in capitals', async () => {
    route('http://page.test/', serve(ARTICLE, 'Text/HTML; Charset=UTF-8'));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('ok');
  });

  it.each(['application/json', 'image/png', 'application/xhtml+xml', 'text/htmlx', undefined])(
    'refuses the content type %s without reading the body',
    async (contentType) => {
      route('http://page.test/', (_req, res) => {
        res.writeHead(200, contentType === undefined ? {} : { 'content-type': contentType });
        // A body that never ends: it is not read.
        res.write('x'.repeat(1024));
      });
      expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('unsupported-type');
    },
  );

  it.each([404, 500, 304, 300])('fails on the HTTP status %i', async (status) => {
    route('http://page.test/', (_req, res) => {
      res.writeHead(status, { 'content-type': 'text/html' }).end(ARTICLE);
    });
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('http-error');
  });

  it.each([
    ['an empty page', ''],
    ['a page without text', '<html><body><img src="a.png"></body></html>'],
  ])('finds nothing to read in %s', async (_case, body) => {
    route('http://page.test/', serve(body));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('unreadable');
  });

  it('finds nothing to read in blank plain text', async () => {
    route('http://page.test/', serve(' \n\t\n ', 'text/plain'));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('unreadable');
  });

  it('never loads a resource of the page, nor runs its scripts', async () => {
    const page = ARTICLE.replace(
      '</article>',
      '<img src="/pixel.png"><iframe src="/frame"></iframe><link rel="stylesheet" href="/style.css">' +
        '<script src="/script.js"></script><script>fetch("/inline")</script></article>',
    );
    route('http://page.test/', serve(page));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('ok');
    expect(requests.map((request) => request.path)).toEqual(['/']);
  });

  it.each([
    ['plain text', 'a'.repeat(MAX_TEXT_LENGTH * 2), 'text/plain'],
    [
      'an article',
      ARTICLE.replace('Fin de', `${'mot '.repeat(MAX_TEXT_LENGTH)}Fin de`),
      'text/html',
    ],
  ])('cuts the text of %s, and says so', async (_case, body, contentType) => {
    route('http://page.test/', serve(body, contentType));
    const result = await reader.readPage('http://page.test/', SIGNAL);
    expect(result.ok && result.page.text).toHaveLength(MAX_TEXT_LENGTH);
    expect(result.ok && result.page.truncated).toBe(true);
  });
});

describe('readPage: addresses', () => {
  it.each([
    'http://0/',
    'http://0177.0.0.1/',
    'http://0x7f.1/',
    'http://2130706433/',
    'http://127.1/',
    'http://[::ffff:7f00:1]/',
    'http://[::]/',
    'http://localhost./',
    'http://localhost/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://page.test:8080/',
    withCredentials('http://page.test/', 'user', 'pass'),
    'ftp://page.test/',
    'file:///etc/passwd',
    'not a url',
  ])('refuses %s before any resolution or connection', async (url) => {
    expect(failure(await reader.readPage(url, SIGNAL))).toBe('refused');
    expect(network.resolve).not.toHaveBeenCalled();
    expect(network.open).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it.each([
    ['a private address among public ones', 'mixed.test'],
    ['a private address', 'private.test'],
  ])('refuses a name that resolves to %s, without connecting', async (_case, host) => {
    route(`http://${host}/`, serve(ARTICLE));
    expect(failure(await reader.readPage(`http://${host}/`, SIGNAL))).toBe('refused');
    expect(network.resolve.mock.calls[0]?.[0]).toBe(host);
    expect(network.open).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it('fails when the name does not resolve', async () => {
    expect(failure(await reader.readPage('http://unknown.test/', SIGNAL))).toBe('unreachable');
  });

  it('fails when the connection fails', async () => {
    expect(failure(await reader.readPage('http://down.test/', SIGNAL))).toBe('unreachable');
  });

  it('refuses local addresses with the production network too', async () => {
    const production = createPageReader({ log: LOG });
    for (const url of ['http://localhost./', 'http://127.0.0.1/', 'http://[::1]/', 'http://0/']) {
      expect(failure(await production.readPage(url, SIGNAL))).toBe('refused');
    }
  });
});

describe('readPage: redirects', () => {
  it(`follows up to ${String(MAX_REDIRECTS)} redirects, each to a checked address`, async () => {
    route('http://page.test/one', redirect('/two', 301));
    route('http://page.test/two', redirect('http://other.test/three', 303));
    route('http://other.test/three', redirect('four', 307));
    route('http://other.test/four', serve(ARTICLE));
    const result = await reader.readPage('http://page.test/one', SIGNAL);
    expect(result.ok && result.page.site).toBe('other.test');
    expect(
      requests.map(({ host, path, method }) => `${String(method)} ${String(host)}${String(path)}`),
    ).toEqual([
      'GET page.test/one',
      'GET page.test/two',
      'GET other.test/three',
      'GET other.test/four',
    ]);
    // Every connection resolves and checks its host anew.
    expect(new Set(network.resolve.mock.calls.map(([host]) => host))).toEqual(
      new Set(['page.test', 'other.test']),
    );
    for (const [addresses, options] of network.open.mock.calls) {
      expect(addresses).toEqual(options.hostname === 'page.test' ? [PUBLIC] : [OTHER_PUBLIC]);
    }
  });

  it(`fails past ${String(MAX_REDIRECTS)} redirects, without following the last one`, async () => {
    route('http://page.test/1', redirect('/2'));
    route('http://page.test/2', redirect('/3', 308));
    route('http://page.test/3', redirect('/4'));
    route('http://page.test/4', redirect('/5'));
    route('http://page.test/5', serve(ARTICLE));
    expect(failure(await reader.readPage('http://page.test/1', SIGNAL))).toBe('too-many-redirects');
    expect(requests.map(({ path }) => path)).toEqual(['/1', '/2', '/3', '/4']);
  });

  it.each([
    'http://127.0.0.1/admin',
    'http://[::1]/',
    'http://localhost:80/',
    'http://page.test:8080/',
    'file:///etc/passwd',
    'http://user@page.test/next',
  ])('refuses a redirect to %s', async (location) => {
    route('http://page.test/', redirect(location));
    route('http://page.test/next', serve(ARTICLE));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('refused');
    expect(requests).toHaveLength(1);
    expect(network.open).toHaveBeenCalledTimes(1);
  });

  it.each(['http://private.test/', 'http://mixed.test/'])(
    'refuses a redirect to %s, without connecting',
    async (location) => {
      route('http://page.test/', redirect(location));
      expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('refused');
      expect(requests).toHaveLength(1);
      expect(network.open).toHaveBeenCalledTimes(1);
    },
  );

  it('fails on a redirect without a location', async () => {
    route('http://page.test/', (_req, res) => {
      res.writeHead(302).end();
    });
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('http-error');
  });

  it('fails on a redirect to an invalid location', async () => {
    route('http://page.test/', redirect('http://[bad/'));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('http-error');
  });

  it('never sends back a cookie it was given', async () => {
    route('http://page.test/', redirect('/next', 302, { 'set-cookie': 'session=secret; Path=/' }));
    route('http://page.test/next', serve(ARTICLE));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('ok');
    expect(requests[1]?.headers).not.toHaveProperty('cookie');
  });
});

describe('readPage: size', () => {
  it(`reads a body of exactly ${String(MAX_PAGE_BYTES)} bytes`, async () => {
    route('http://page.test/', serve('a'.repeat(MAX_PAGE_BYTES), 'text/plain'));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('ok');
  });

  it('refuses a body one byte larger', async () => {
    route('http://page.test/', serve('a'.repeat(MAX_PAGE_BYTES + 1), 'text/plain'));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('too-large');
  });

  it('counts the bytes after decompression', async () => {
    const compressed = gzipSync('a'.repeat(MAX_PAGE_BYTES + 1));
    expect(compressed.byteLength).toBeLessThan(MAX_PAGE_BYTES / 100);
    route('http://page.test/', (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' })
        .end(compressed);
    });
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('too-large');
  });

  it('stops reading a body that never ends, and closes the connection', async () => {
    route('http://page.test/', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      const chunk = 'a'.repeat(64 * 1024);
      const write = (): void => {
        if (!res.destroyed && res.write(chunk)) setImmediate(write);
        else if (!res.destroyed) res.once('drain', write);
      };
      write();
    });
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('too-large');
    await vi.waitFor(() => {
      expect(requests[0]?.closed).toBe(true);
    });
  });
});

describe('readPage: time', () => {
  it(`gives up after ${String(PAGE_TIMEOUT_MS)} ms without an answer`, async () => {
    const timers = manualTimers();
    route('http://page.test/', () => {
      // Never answers.
    });
    const pending = createPageReader({ log: LOG, network, timers }).readPage(
      'http://page.test/',
      SIGNAL,
    );
    await requestsReceived(1);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    timers.advance(PAGE_TIMEOUT_MS - 1);
    // The deadline is the only timer: as long as it waits, nothing ends the read.
    expect(timers.pending()).toBe(1);
    expect(settled).toBe(false);
    timers.advance(1);
    expect(failure(await pending)).toBe('timeout');
    await vi.waitFor(() => {
      expect(requests[0]?.closed).toBe(true);
    });
  });

  it('gives up on a body that stops coming', async () => {
    const timers = manualTimers();
    route('http://page.test/', stalled);
    const pending = createPageReader({ log: LOG, network, timers }).readPage(
      'http://page.test/',
      SIGNAL,
    );
    await requestsReceived(1);
    timers.advance(PAGE_TIMEOUT_MS);
    expect(failure(await pending)).toBe('timeout');
    await vi.waitFor(() => {
      expect(requests[0]?.closed).toBe(true);
    });
  });

  it('leaves no timer behind', async () => {
    const timers = manualTimers();
    route('http://page.test/', serve(ARTICLE));
    await createPageReader({ log: LOG, network, timers }).readPage('http://page.test/', SIGNAL);
    expect(timers.pending()).toBe(0);
  });

  it('stops when the caller aborts while waiting for the answer', async () => {
    route('http://page.test/', () => {
      // Never answers.
    });
    const controller = new AbortController();
    const pending = reader.readPage('http://page.test/', controller.signal);
    await requestsReceived(1);
    controller.abort();
    expect(failure(await pending)).toBe('aborted');
  });

  it('stops when the caller aborts while reading the body', async () => {
    route('http://page.test/', stalled);
    const controller = new AbortController();
    const pending = reader.readPage('http://page.test/', controller.signal);
    await requestsReceived(1);
    controller.abort();
    expect(failure(await pending)).toBe('aborted');
    await vi.waitFor(() => {
      expect(requests[0]?.closed).toBe(true);
    });
  });

  it('does not start when the caller has already aborted', async () => {
    route('http://page.test/', serve(ARTICLE));
    expect(failure(await reader.readPage('http://page.test/', AbortSignal.abort()))).toBe(
      'aborted',
    );
    expect(requests).toHaveLength(0);
  });
});

describe('readPage: pages that take long to go through', () => {
  it('ends a page that takes long to go through by the deadline, the server running meanwhile', async () => {
    const timers = manualTimers();
    // Readability needs more than 15 s to go through it.
    route('http://page.test/', serve(nestedPage(2000)));
    const pending = createPageReader({ log: LOG, network, timers }).readPage(
      'http://page.test/',
      SIGNAL,
    );
    await vi.waitFor(() => {
      expect(requests[0]?.served).toBe(true);
    });
    // A real timer of the server keeps firing while the page is gone through: 20 ticks of
    // 5 ms within the second `waitFor` allows, where a blocked event loop gives none.
    let ticks = 0;
    const interval = setInterval(() => {
      ticks += 1;
    }, 5);
    try {
      await vi.waitFor(() => {
        expect(ticks).toBeGreaterThanOrEqual(20);
      });
    } finally {
      clearInterval(interval);
    }
    const deadline = Date.now();
    timers.advance(PAGE_TIMEOUT_MS);
    expect(failure(await pending)).toBe('timeout');
    expect(Date.now() - deadline).toBeLessThan(1000);
  });

  it(`does not go through a page of more than ${String(MAX_ELEMENTS)} elements`, async () => {
    route('http://page.test/', serve(articlePage('<span></span>'.repeat(MAX_ELEMENTS))));
    expect(failure(await reader.readPage('http://page.test/', SIGNAL))).toBe('unreadable');
  });

  it('stops going through a page when the caller aborts', async () => {
    route('http://page.test/', serve(nestedPage(2000)));
    const controller = new AbortController();
    const pending = reader.readPage('http://page.test/', controller.signal);
    await vi.waitFor(() => {
      expect(requests[0]?.served).toBe(true);
    });
    const start = Date.now();
    controller.abort();
    expect(failure(await pending)).toBe('aborted');
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
