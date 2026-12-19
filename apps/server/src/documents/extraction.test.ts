import { type ChildProcess, fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';

import { buildDocx, buildFlatePdf, buildPdf, buildXlsx } from '../../test/documents.js';
import { MEDIA_TYPES } from './bounds.js';
import {
  createDocumentExtractor,
  DOCUMENT_EXTRACTION_TIMEOUT_MS,
  DOCUMENT_EXTRACTOR_MEMORY_MB,
  DOCUMENT_EXTRACTOR_RSS_MB,
  MAX_CONCURRENT_DOCUMENT_EXTRACTIONS,
  MAX_WAITING_DOCUMENT_EXTRACTIONS,
} from './extraction.js';

// The real `fork`, watched, and replaced by a fake child where a test needs one.
vi.mock(import('node:child_process'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, fork: vi.fn(original.fork) as unknown as typeof original.fork };
});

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

function forkFakes(...children: FakeChild[]): void {
  for (const child of children) {
    vi.mocked(fork).mockImplementationOnce(() => child as unknown as ChildProcess);
  }
}

async function sent(child: FakeChild): Promise<void> {
  await vi.waitFor(() => {
    expect(child.send).toHaveBeenCalled();
  });
}

function silentLog() {
  return { warn: vi.fn<(details: object, message: string) => void>() };
}

afterEach(() => {
  vi.mocked(fork).mockReset();
});

describe('createDocumentExtractor', () => {
  it('reads a PDF, a Word document and a workbook in its process', async () => {
    const extractor = createDocumentExtractor(silentLog());
    expect(
      await extractor.extract(buildPdf([['Préavis de trois mois.']]), 'bail.pdf'),
    ).toMatchObject({
      ok: true,
      kind: 'pdf',
      pages: 1,
      parts: [{ position: 1, text: 'Préavis de trois mois.' }],
    });
    expect(
      await extractor.extract(buildDocx([{ heading: 1, text: 'Titre' }]), 'a.docx'),
    ).toMatchObject({ ok: true, kind: 'word', parts: [{ text: '# Titre' }] });
    expect(
      await extractor.extract(buildXlsx([{ name: 'F', rows: [['a']] }]), 'a.xlsx'),
    ).toMatchObject({ ok: true, kind: 'sheet', sheets: 1 });
  });

  it('gives the reason a document is refused', async () => {
    const extractor = createDocumentExtractor(silentLog());
    expect(await extractor.extract(buildPdf([['x']], { encrypted: true }), 'a.pdf')).toEqual({
      ok: false,
      reason: 'password',
    });
  });

  it('runs in a process of its own: bounded memory, no environment, no file but its code', async () => {
    expect(DOCUMENT_EXTRACTOR_MEMORY_MB).toBe(512);
    await createDocumentExtractor(silentLog()).extract(Buffer.from('texte'), 'a.txt');
    const [file, args, options] = vi.mocked(fork).mock.calls[0] ?? [];
    expect(args).toEqual([]);
    expect(options?.env).toEqual({});
    // The bytes as they are, not as JSON.
    expect(options?.serialization).toBe('advanced');
    const execArgv = options?.execArgv ?? [];
    expect(execArgv).toContain(`--max-old-space-size=${String(DOCUMENT_EXTRACTOR_MEMORY_MB)}`);
    expect(execArgv).toContain('--permission');
    expect(String(file)).toMatch(/\/dist\/document-extractor\.mjs$/);
    expect(existsSync(String(file))).toBe(true);
    expect(execArgv.filter((flag) => flag.startsWith('--allow-'))).toEqual([
      `--allow-fs-read=${String(file)}`,
    ]);
  });

  it(`refuses as too complex a document whose reading takes more than ${String(DOCUMENT_EXTRACTOR_RSS_MB)} MiB, Buffers counted`, async () => {
    expect(DOCUMENT_EXTRACTOR_RSS_MB).toBe(768);
    // 128 MiB of blanks, about 130 kB sent: pdf.js holds them, and more, outside its heap. A bound
    // of 250 MiB here, for the test to stay light; the trap goes past it as it would past 768.
    const trap = buildFlatePdf(128 * 1024 * 1024);
    expect(trap.length).toBeLessThan(200_000);
    const log = silentLog();
    const extraction = await createDocumentExtractor(log, { maxRssMb: 250 }).extract(
      trap,
      'piège.pdf',
    );
    expect(extraction).toEqual({ ok: false, reason: 'too_complex' });
    expect(log.warn).toHaveBeenCalledWith(
      { rssMb: expect.any(Number) as number, maxRssMb: 250 },
      'document extraction process failed',
    );
  });

  it('refuses as too complex a document whose process ends without an answer', async () => {
    const child = new FakeChild();
    forkFakes(child);
    const log = silentLog();
    const pending = createDocumentExtractor(log).extract(Buffer.from('x'), 'a.txt');
    await sent(child);
    // Out of memory, say.
    child.emit('close', null, 'SIGABRT');
    expect(await pending).toEqual({ ok: false, reason: 'too_complex' });
    expect(log.warn).toHaveBeenCalledWith(
      { code: null, signal: 'SIGABRT' },
      'document extraction process failed',
    );
  });

  it.each([
    ['a number', 42],
    ['an unknown kind', { ok: true, kind: 'image', mediaType: 'x', parts: [] }],
    ['an unknown reason', { ok: false, reason: 'boom' }],
    [
      'a page without number',
      { ok: true, kind: 'pdf', mediaType: MEDIA_TYPES.pdf, parts: [{ text: 'a' }] },
    ],
    ['a type it never serves', { ok: true, kind: 'text', mediaType: 'text/html', parts: [] }],
    [
      'a kind its type cannot be',
      { ok: true, kind: 'word', mediaType: MEDIA_TYPES.pdf, parts: [] },
    ],
  ])('finds unreadable a document whose process answers %s', async (_case, reply) => {
    const child = new FakeChild();
    forkFakes(child);
    const pending = createDocumentExtractor(silentLog()).extract(Buffer.from('x'), 'a.txt');
    await sent(child);
    child.emit('message', reply);
    expect(await pending).toEqual({ ok: false, reason: 'unreadable' });
  });

  it(`refuses as too complex a document not read within its time (${String(DOCUMENT_EXTRACTION_TIMEOUT_MS / 1000)} s), and kills its process`, async () => {
    expect(DOCUMENT_EXTRACTION_TIMEOUT_MS).toBe(60_000);
    const child = new FakeChild();
    forkFakes(child);
    const log = silentLog();
    const pending = createDocumentExtractor(log, { timeoutMs: 20 }).extract(
      Buffer.from('x'),
      'a.txt',
    );
    expect(await pending).toEqual({ ok: false, reason: 'too_complex' });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(log.warn).toHaveBeenCalledWith({ timeoutMs: 20 }, 'document extraction timed out');
  });

  it(`reads ${String(MAX_CONCURRENT_DOCUMENT_EXTRACTIONS)} documents at a time, the others waiting their turn`, async () => {
    expect(MAX_CONCURRENT_DOCUMENT_EXTRACTIONS).toBe(2);
    const children = [new FakeChild(), new FakeChild(), new FakeChild()];
    forkFakes(...children);
    const extractor = createDocumentExtractor(silentLog());
    const pending = children.map(() => extractor.extract(Buffer.from('x'), 'a.txt'));
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(2);
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(fork).toHaveBeenCalledTimes(2);
    const done = { ok: true, kind: 'text', mediaType: MEDIA_TYPES.text, parts: [] };
    children[0]?.emit('message', done);
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(3);
    });
    children[1]?.emit('message', done);
    children[2]?.emit('message', done);
    expect(await Promise.all(pending)).toEqual([done, done, done]);
  });

  it(`lets ${String(MAX_WAITING_DOCUMENT_EXTRACTIONS)} documents wait their turn, and answers busy to the next ones`, async () => {
    expect(MAX_WAITING_DOCUMENT_EXTRACTIONS).toBe(4);
    const running = [new FakeChild(), new FakeChild()];
    const waiting = [new FakeChild(), new FakeChild(), new FakeChild(), new FakeChild()];
    forkFakes(...running, ...waiting);
    const extractor = createDocumentExtractor(silentLog());
    const pending = [...running, ...waiting].map(() =>
      extractor.extract(Buffer.from('x'), 'a.txt'),
    );
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(2);
    });
    expect(await extractor.extract(Buffer.from('x'), 'a.txt')).toEqual({
      ok: false,
      reason: 'busy',
    });
    const done = { ok: true, kind: 'text', mediaType: MEDIA_TYPES.text, parts: [] };
    for (const child of [...running, ...waiting]) {
      await sent(child);
      child.emit('message', done);
    }
    expect(await Promise.all(pending)).toEqual(Array.from({ length: 6 }, () => done));
  });

  it('stops waiting its turn as soon as the caller gives up, and never starts', async () => {
    const running = [new FakeChild(), new FakeChild()];
    forkFakes(...running);
    const extractor = createDocumentExtractor(silentLog());
    const first = running.map(() => extractor.extract(Buffer.from('x'), 'a.txt'));
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(2);
    });
    const caller = new AbortController();
    const abandoned = extractor.extract(Buffer.from('x'), 'a.txt', caller.signal);
    const reason = new Error('The client left.');
    caller.abort(reason);
    await expect(abandoned).rejects.toBe(reason);
    const done = { ok: true, kind: 'text', mediaType: MEDIA_TYPES.text, parts: [] };
    for (const child of running) child.emit('message', done);
    await Promise.all(first);
    await new Promise((resolve) => setImmediate(resolve));
    expect(fork).toHaveBeenCalledTimes(2);
  });

  it('kills the reading as soon as the caller gives up', async () => {
    const child = new FakeChild();
    forkFakes(child);
    const caller = new AbortController();
    const pending = createDocumentExtractor(silentLog()).extract(
      Buffer.from('x'),
      'a.txt',
      caller.signal,
    );
    await sent(child);
    caller.abort(new Error('The client left.'));
    await expect(pending).rejects.toThrow('The client left.');
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('answers busy to a document whose time runs out before its turn comes', async () => {
    const running = [new FakeChild(), new FakeChild()];
    forkFakes(...running);
    // The turns are the server's: two documents read by one extractor hold them both.
    const first = running.map(() =>
      createDocumentExtractor(silentLog()).extract(Buffer.from('x'), 'a.txt'),
    );
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(2);
    });
    const log = silentLog();
    const waiting = createDocumentExtractor(log, { timeoutMs: 50 }).extract(
      Buffer.from('x'),
      'a.txt',
    );
    // Not read, too many before it: the server is busy, the document is not too complex.
    expect(await waiting).toEqual({ ok: false, reason: 'busy' });
    expect(fork).toHaveBeenCalledTimes(2);
    const done = { ok: true, kind: 'text', mediaType: MEDIA_TYPES.text, parts: [] };
    for (const child of running) child.emit('message', done);
    await Promise.all(first);
  });

  it('counts the time spent waiting its turn in the time a document may take, too complex past it while read', async () => {
    const running = [new FakeChild(), new FakeChild()];
    const late = new FakeChild();
    forkFakes(...running, late);
    const extractor = createDocumentExtractor(silentLog(), { timeoutMs: 400 });
    const first = running.map(() => extractor.extract(Buffer.from('x'), 'a.txt'));
    await vi.waitFor(() => {
      expect(fork).toHaveBeenCalledTimes(2);
    });
    const started = Date.now();
    const pending = extractor.extract(Buffer.from('x'), 'a.txt');
    await new Promise((resolve) => setTimeout(resolve, 250));
    running[0]?.emit('message', { ok: true, kind: 'text', mediaType: MEDIA_TYPES.text, parts: [] });
    // Its turn came after 250 ms: 150 ms are left of its 400, not 400 more.
    expect(await pending).toEqual({ ok: false, reason: 'too_complex' });
    expect(Date.now() - started).toBeLessThan(600);
    expect(late.kill).toHaveBeenCalledWith('SIGKILL');
    await Promise.all(first);
  });
});
