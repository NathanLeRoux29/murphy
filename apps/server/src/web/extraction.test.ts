import { type ChildProcess, execFileSync, fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';

import { articlePage, nestedPage, PARAGRAPH } from '../../test/pages.js';
import {
  countOpeningTags,
  createExtractor,
  EXTRACTOR_MEMORY_MB,
  EXTRACTOR_RSS_MB,
  type ExtractionLog,
  killLiveExtractions,
  MAX_CONCURRENT_EXTRACTIONS,
  MAX_ELEMENTS,
} from './extraction.js';
import { MAX_TEXT_LENGTH } from './pageText.js';

// The real `fork`, watched, and replaced by a fake child where a test needs one.
vi.mock(import('node:child_process'), async (importOriginal) => {
  const original = await importOriginal();
  // A cast: `vi.fn` keeps only one of the overloads of `fork`.
  return { ...original, fork: vi.fn(original.fork) as unknown as typeof original.fork };
});

// The real `readFile`, watched: the memory of a fake child is read from a fake `/proc`.
vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, readFile: vi.fn(original.readFile) as unknown as typeof original.readFile };
});

const SIGNAL = new AbortController().signal;

/** A child process that does what the test tells it, and nothing else. */
class FakeChild extends EventEmitter {
  send: Mock<(message: unknown, callback?: (error: Error | null) => void) => boolean> = vi.fn(
    (_message: unknown, callback?: (error: Error | null) => void) => {
      callback?.(null);
      return true;
    },
  );
  kill: Mock<(signal?: string) => boolean> = vi.fn(() => true);
}

/** Makes the next `fork` calls return these fake children, in order. */
function forkFakes(...children: FakeChild[]): void {
  for (const child of children) {
    vi.mocked(fork).mockImplementationOnce(() => child as unknown as ChildProcess);
  }
}

/** Waits until the page was sent to the child: it is then listened to. */
async function sent(child: FakeChild): Promise<void> {
  await vi.waitFor(() => {
    expect(child.send).toHaveBeenCalled();
  });
}

/** A log that writes nothing and remembers what it was told. */
function silentLog(): { warn: Mock<ExtractionLog['warn']> } {
  return { warn: vi.fn<ExtractionLog['warn']>() };
}

afterEach(() => {
  // Back to the real `fork`, watched afresh.
  vi.mocked(fork).mockReset();
});

describe('countOpeningTags', () => {
  it.each([
    ['<p>a</p><br><img src="x">', 3],
    ['<P CLASS="x">a</P>', 1],
    ['a < b, c<d', 1],
    ['</p></div>', 0],
    ['<!doctype html><?xml version="1.0"?><html>', 1],
    // A bound on the tags written: what a comment or a script holds counts too.
    ['<!-- <b> --><script>a<b</script>', 3],
  ])('counts the tags %j may open: %i', (html, count) => {
    expect(countOpeningTags(html, 100)).toBe(count);
  });

  it('stops counting past the limit', () => {
    expect(countOpeningTags('<a'.repeat(1000), 10)).toBe(11);
    expect(countOpeningTags('<a'.repeat(10), 10)).toBe(10);
  });

  it('counts 2 MiB of tags in one pass, without blocking the server', () => {
    const html = '<a'.repeat(1024 * 1024);
    const start = performance.now();
    expect(countOpeningTags(html, Number.MAX_SAFE_INTEGER)).toBe(1024 * 1024);
    // About 10 ms alone, 40 ms with coverage, a few hundred under coverage on a busy machine: a
    // count that went back over the text would take minutes, so 5 s still tells them apart.
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe('createExtractor', () => {
  it('gives the cleaned title and text of the article', async () => {
    const page = articlePage().replace(
      '<title>Le titre</title>',
      '<title>Le\u202e titre\u0007</title>',
    );
    const article = await createExtractor(silentLog()).extractArticle(page, SIGNAL);
    expect(article?.title).toBe('Le titre');
    expect(article?.text).toContain(`${PARAGRAPH.repeat(6).trim()}\n\nDeuxième paragraphe.`);
    expect(article?.truncated).toBe(false);
  });

  it('says when the text was cut', async () => {
    const page = articlePage(`<p>${'mot '.repeat(MAX_TEXT_LENGTH)}</p>`);
    const article = await createExtractor(silentLog()).extractArticle(page, SIGNAL);
    expect(article?.text).toHaveLength(MAX_TEXT_LENGTH);
    expect(article?.truncated).toBe(true);
  });

  it('finds nothing in a page without text, and says nothing about it', async () => {
    const log = silentLog();
    const page = '<html><body><img src="x"></body></html>';
    expect(await createExtractor(log).extractArticle(page, SIGNAL)).toBeNull();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it(`finds nothing in a page of more than ${String(MAX_ELEMENTS)} elements, without parsing it`, async () => {
    expect(MAX_ELEMENTS).toBe(20_000);
    const page = `<p>${PARAGRAPH}</p>${'<div>'.repeat(MAX_ELEMENTS)}`;
    expect(await createExtractor(silentLog()).extractArticle(page, SIGNAL)).toBeNull();
    expect(fork).not.toHaveBeenCalled();
  });

  it('runs in a process of its own: bounded memory, no environment, no file but its code', async () => {
    expect(EXTRACTOR_MEMORY_MB).toBe(256);
    await createExtractor(silentLog()).extractArticle(articlePage(), SIGNAL);
    const [file, args, options] = vi.mocked(fork).mock.calls[0] ?? [];
    expect(args).toEqual([]);
    // The server's secrets (access code, model key) never reach the code that reads pages.
    expect(options?.env).toEqual({});
    const execArgv = options?.execArgv ?? [];
    expect(execArgv).toContain(`--max-old-space-size=${String(EXTRACTOR_MEMORY_MB)}`);
    // Node's permission model: no write, no child process, no worker, and one file to read,
    // the extraction bundled with its packages.
    expect(execArgv).toContain('--permission');
    expect(String(file)).toMatch(/\/dist\/extractor\.mjs$/);
    expect(existsSync(String(file))).toBe(true);
    expect(execArgv.filter((flag) => flag.startsWith('--allow-'))).toEqual([
      `--allow-fs-read=${String(file)}`,
    ]);
  });

  it(`kills its process past ${String(EXTRACTOR_RSS_MB)} MiB of resident memory, Buffers counted`, async () => {
    expect(EXTRACTOR_RSS_MB).toBe(512);
    const child = Object.assign(new FakeChild(), { pid: 424_242 });
    forkFakes(child);
    vi.mocked(readFile).mockImplementation((path) =>
      Promise.resolve(
        path === '/proc/424242/status' ? `Name:\tnode\nVmRSS:\t  ${String(600 * 1024)} kB\n` : '',
      ),
    );
    const log = silentLog();
    try {
      expect(await createExtractor(log).extractArticle(articlePage(), SIGNAL)).toBeNull();
    } finally {
      vi.mocked(readFile).mockReset();
    }
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(log.warn).toHaveBeenCalledWith(
      { rssMb: 600, maxRssMb: EXTRACTOR_RSS_MB },
      'page extraction process failed',
    );
  });

  it("cannot read the server's files, not even through the links pnpm makes", async () => {
    await createExtractor(silentLog()).extractArticle(articlePage(), SIGNAL);
    const [file, , options] = vi.mocked(fork).mock.calls[0] ?? [];
    const server = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
    const paths = [
      String(file),
      server('package.json'),
      server('src/web/extraction.ts'),
      // pnpm links the workspace's packages from the root `node_modules`.
      server('../../node_modules/.pnpm/node_modules/@murphy/server/package.json'),
    ];
    expect(existsSync(paths[3] ?? '')).toBe(true);
    // The same flags as the extraction, running a script that tries to read each path.
    const script = `import { readFileSync } from 'node:fs';
for (const path of process.argv.slice(1)) {
  try { readFileSync(path); console.log('read'); } catch (error) { console.log(error.code); }
}`;
    const output = execFileSync(
      process.execPath,
      [...(options?.execArgv ?? []), '--input-type=module', '-e', script, ...paths],
      { env: {}, encoding: 'utf8' },
    );
    expect(output.trim().split('\n')).toEqual([
      'read',
      'ERR_ACCESS_DENIED',
      'ERR_ACCESS_DENIED',
      'ERR_ACCESS_DENIED',
    ]);
  });

  it('keeps the server running while a page takes long to go through', async () => {
    const controller = new AbortController();
    const pending = createExtractor(silentLog()).extractArticle(
      nestedPage(2000),
      controller.signal,
    );
    // The server stays free: its timers fire while the extraction process works.
    let ticks = 0;
    const interval = setInterval(() => {
      ticks += 1;
    }, 5);
    try {
      await vi.waitFor(
        () => {
          expect(ticks).toBeGreaterThanOrEqual(20);
        },
        { timeout: 2000 },
      );
    } finally {
      clearInterval(interval);
    }
    controller.abort(new Error('stop'));
    await expect(pending).rejects.toThrow('stop');
  });

  it('kills the extraction as soon as the page is abandoned', async () => {
    const controller = new AbortController();
    const pending = createExtractor(silentLog()).extractArticle(
      nestedPage(2000),
      controller.signal,
    );
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalled();
    });
    controller.abort(new Error('stop'));
    await expect(pending).rejects.toThrow('stop');
    const child = vi.mocked(fork).mock.results[0]?.value as ChildProcess;
    await vi.waitFor(() => {
      expect(child.signalCode).toBe('SIGKILL');
    });
  });

  it('does not start once the page is abandoned', async () => {
    const extractor = createExtractor(silentLog());
    await expect(
      extractor.extractArticle(articlePage(), AbortSignal.abort(new Error('gone'))),
    ).rejects.toThrow('gone');
    expect(fork).not.toHaveBeenCalled();
  });
});

describe('createExtractor: a process that fails', () => {
  it('finds nothing, and the server lives on, when the process cannot start', async () => {
    const child = new FakeChild();
    forkFakes(child);
    const log = silentLog();
    const pending = createExtractor(log).extractArticle(articlePage(), SIGNAL);
    await sent(child);
    // Node reports EAGAIN, ENOMEM, EMFILE or ENOENT this way: without a listener, it would throw.
    child.emit('error', Object.assign(new Error('spawn EAGAIN'), { code: 'EAGAIN' }));
    expect(await pending).toBeNull();
    expect(log.warn).toHaveBeenCalledWith({ code: 'EAGAIN' }, 'page extraction process failed');
  });

  it('finds nothing when `fork` itself throws', async () => {
    vi.mocked(fork).mockImplementationOnce(() => {
      throw Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' });
    });
    expect(await createExtractor(silentLog()).extractArticle(articlePage(), SIGNAL)).toBeNull();
  });

  it('finds nothing when the process has no channel to send the page on', async () => {
    const child = new FakeChild();
    Object.assign(child, { send: undefined });
    forkFakes(child);
    expect(await createExtractor(silentLog()).extractArticle(articlePage(), SIGNAL)).toBeNull();
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('finds nothing when sending the page throws', async () => {
    const child = new FakeChild();
    child.send.mockImplementation(() => {
      throw new Error('channel closed');
    });
    forkFakes(child);
    expect(await createExtractor(silentLog()).extractArticle(articlePage(), SIGNAL)).toBeNull();
  });

  it('finds nothing when sending the page fails', async () => {
    const child = new FakeChild();
    child.send.mockImplementation((_message, callback) => {
      callback?.(new Error('EPIPE'));
      return false;
    });
    forkFakes(child);
    expect(await createExtractor(silentLog()).extractArticle(articlePage(), SIGNAL)).toBeNull();
  });

  it.each([
    ['a number', 42],
    ['an untitled text', { text: 'x' }],
    ['a title and a text that are not strings', { title: 1, text: ['x'] }],
    ['a string', 'article'],
  ])('finds nothing when the process answers %s', async (_case, reply) => {
    const child = new FakeChild();
    forkFakes(child);
    const pending = createExtractor(silentLog()).extractArticle(articlePage(), SIGNAL);
    await sent(child);
    child.emit('message', reply);
    expect(await pending).toBeNull();
  });

  it('takes an answer that comes after the process exited, before its channel closed', async () => {
    const child = new FakeChild();
    forkFakes(child);
    const pending = createExtractor(silentLog()).extractArticle(articlePage(), SIGNAL);
    await sent(child);
    child.emit('exit', 0, null);
    child.emit('message', { title: 'Titre', text: 'Le texte.' });
    child.emit('close', 0, null);
    expect(await pending).toEqual({ title: 'Titre', text: 'Le texte.', truncated: false });
  });

  it('logs each process that ends without an answer once, how it ended but not the page', async () => {
    const log = silentLog();
    const extractor = createExtractor(log);
    for (const [code, signal] of [
      [1, null],
      [null, 'SIGABRT'],
    ] as const) {
      const child = new FakeChild();
      forkFakes(child);
      const pending = extractor.extractArticle(articlePage(), SIGNAL);
      await sent(child);
      child.emit('close', code, signal);
      // After the failure, nothing more is logged about the same process.
      child.emit('error', new Error('kill ESRCH'));
      child.emit('close', code, signal);
      expect(await pending).toBeNull();
    }
    expect(log.warn.mock.calls).toEqual([
      [{ code: 1, signal: null }, 'page extraction process failed'],
      [{ code: null, signal: 'SIGABRT' }, 'page extraction process failed'],
    ]);
  });
});

describe('createExtractor: several pages at once', () => {
  it(`goes through ${String(MAX_CONCURRENT_EXTRACTIONS)} pages at a time, the others waiting their turn`, async () => {
    expect(MAX_CONCURRENT_EXTRACTIONS).toBe(2);
    const children = [new FakeChild(), new FakeChild(), new FakeChild()];
    forkFakes(...children);
    const extractor = createExtractor(silentLog());
    const pending = children.map(() => extractor.extractArticle(articlePage(), SIGNAL));
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(2);
    });
    // A turn, then another: the third still waits.
    await new Promise((resolve) => setImmediate(resolve));
    expect(fork).toHaveBeenCalledTimes(2);
    children[0]?.emit('message', { title: 'Un', text: 'Premier.' });
    expect(await pending[0]).toMatchObject({ title: 'Un' });
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(3);
    });
    children[1]?.emit('message', { title: 'Deux', text: 'Deuxième.' });
    children[2]?.emit('message', { title: 'Trois', text: 'Troisième.' });
    expect(await Promise.all(pending.slice(1))).toMatchObject([
      { title: 'Deux' },
      { title: 'Trois' },
    ]);
  });

  it('never starts a page abandoned while it waited its turn', async () => {
    const children = [new FakeChild(), new FakeChild(), new FakeChild(), new FakeChild()];
    forkFakes(...children);
    const extractor = createExtractor(silentLog());
    const first = extractor.extractArticle(articlePage(), SIGNAL);
    const second = extractor.extractArticle(articlePage(), SIGNAL);
    // The page's deadline, or its caller.
    const deadline = new AbortController();
    const waiting = extractor.extractArticle(articlePage(), deadline.signal);
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(2);
    });
    deadline.abort(new Error('deadline'));
    await expect(waiting).rejects.toThrow('deadline');
    children[0]?.emit('message', { title: 'Un', text: 'Premier.' });
    children[1]?.emit('message', { title: 'Deux', text: 'Deuxième.' });
    await Promise.all([first, second]);
    // Its turn came and went: no process for it, and both turns are free again.
    await new Promise((resolve) => setImmediate(resolve));
    expect(fork).toHaveBeenCalledTimes(2);
    const next = [
      extractor.extractArticle(articlePage(), SIGNAL),
      extractor.extractArticle(articlePage(), SIGNAL),
    ];
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(4);
    });
    children[2]?.emit('message', null);
    children[3]?.emit('message', null);
    expect(await Promise.all(next)).toEqual([null, null]);
  });
});

describe('killLiveExtractions', () => {
  it('kills every process still running when the server exits', async () => {
    expect(process.listeners('exit')).toContain(killLiveExtractions);
    const child = new FakeChild();
    forkFakes(child);
    const controller = new AbortController();
    const pending = createExtractor(silentLog()).extractArticle(articlePage(), controller.signal);
    await sent(child);
    killLiveExtractions();
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    controller.abort(new Error('end'));
    await expect(pending).rejects.toThrow('end');
  });
});
