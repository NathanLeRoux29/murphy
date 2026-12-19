import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  apiErrorSchema,
  DOCUMENT_NAME_HEADER,
  DOCUMENT_PASSWORD_MESSAGE,
  DOCUMENT_TOO_COMPLEX_MESSAGE,
  DOCUMENT_TOO_LARGE_MESSAGE,
  DOCUMENT_UNREADABLE_MESSAGE,
  DOCUMENT_UNSUPPORTED_MESSAGE,
  DOCUMENTS_BUSY_MESSAGE,
  documentSchema,
  MAX_DOCUMENT_BYTES,
  PDF_PASSWORD_MESSAGE,
} from '@murphy/shared';
import Fastify from 'fastify';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { registerCore } from '../core.js';
import type { DocumentExtractor } from '../documents/extraction.js';
import { EXTRACTION_LIMITS, MEDIA_TYPES, type ExtractedPageImage } from '../documents/bounds.js';
import { DocumentFileError, type Documents } from '../documents/service.js';
import { UNATTACHED_TTL_MS } from '../attachments/service.js';
import { buildCfb, buildDocx, buildPdf, buildXlsx, buildZip } from '../../test/documents.js';
import { buildTestApp, TEST_TOKEN, type TestApp } from '../../test/helpers.js';
import { EXIF_WITH_GPS, FAKE_GPS, buildJpeg, plainJpeg } from '../../test/jpeg.js';
import { manualTimers } from '../../test/timers.js';
import { documentRoutes } from './documents.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

/** A route of documents whose extraction finds a scanned PDF of 3 pages, these drawn. */
async function scannedApp(pageImages: ExtractedPageImage[]) {
  const app = Fastify();
  onTestFinished(() => app.close());
  await registerCore(app, { rateLimitMax: 100, accessToken: TEST_TOKEN });
  const extractor: DocumentExtractor = {
    extract: () =>
      Promise.resolve({
        ok: true,
        kind: 'pdf-scanned',
        mediaType: MEDIA_TYPES.pdf,
        pages: 3,
        parts: [],
        pageImages,
      }),
  };
  const save = vi.fn<Documents['save']>(() =>
    Promise.resolve({ id: UNKNOWN_ID } as Awaited<ReturnType<Documents['save']>>),
  );
  await app.register(documentRoutes, { documents: { save } as unknown as Documents, extractor });
  const response = await app.inject({
    method: 'POST',
    url: '/documents',
    headers: { authorization: `Bearer ${TEST_TOKEN}`, 'content-type': 'application/octet-stream' },
    payload: buildPdf([[], [], []]),
  });
  return { response, save };
}
const MINUTE = 60_000;

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

function mode(file: string): number {
  return fs.statSync(file).mode & 0o777;
}

function filesIn(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

function upload(
  test: TestApp,
  body: Buffer | string,
  /** `null`: no header at all. */
  name: string | null = 'document.pdf',
  contentType = 'application/octet-stream',
) {
  return test.app.inject({
    method: 'POST',
    url: '/documents',
    headers: {
      ...test.authHeaders,
      'content-type': contentType,
      ...(name === null ? {} : { [DOCUMENT_NAME_HEADER]: encodeURIComponent(name) }),
    },
    payload: body,
  });
}

async function uploaded(test: TestApp, body: Buffer, name: string | null = 'document.pdf') {
  const response = await upload(test, body, name);
  expect(response.statusCode).toBe(201);
  return documentSchema.parse(response.json());
}

function userMessage(test: TestApp, conversationId = test.db.conversations.create().id): string {
  return test.db.messages.append({
    conversationId,
    role: 'user',
    content: 'Lis ça',
    status: 'complete',
  }).id;
}

describe('POST /documents', () => {
  it('stores a PDF under an id of the server, readable by the server alone, its text read (201)', async () => {
    const test = await buildTestApp();
    const pdf = buildPdf([['Contrat de location'], ['Article 4 : préavis de trois mois.']]);
    const response = await upload(test, pdf, 'contrat location 2026.pdf');
    expect(response.statusCode).toBe(201);
    const document = documentSchema.parse(response.json());
    expect(response.json()).toEqual({
      id: document.id,
      name: 'contrat location 2026.pdf',
      kind: 'pdf',
      bytes: pdf.length,
      pages: 2,
    });
    expect(filesIn(test.documentsDir)).toEqual([document.id]);
    const file = path.join(test.documentsDir, document.id);
    expect(mode(file)).toBe(0o600);
    expect(fs.readFileSync(file)).toEqual(pdf);
    expect(test.db.documents.parts(document.id)).toEqual([
      { position: 1, title: null, text: 'Contrat de location' },
      { position: 2, title: null, text: 'Article 4 : préavis de trois mois.' },
    ]);
  });

  it.each([
    ['a scanned PDF', buildPdf([[], []]), 'scan.pdf', { kind: 'pdf-scanned', pages: 2 }],
    [
      'a Word document',
      buildDocx(['Bonjour'], { pages: 4 }),
      'lettre.docx',
      { kind: 'word', pages: 4 },
    ],
    [
      'a workbook',
      buildXlsx([
        { name: 'A', rows: [['1']] },
        { name: 'B', rows: [['2']] },
      ]),
      'budget.xlsx',
      { kind: 'sheet', sheets: 2 },
    ],
    ['a CSV', Buffer.from('a;b\n1;2\n'), 'comptes.csv', { kind: 'sheet', sheets: 1 }],
    ['a text', Buffer.from('# Notes\n'), 'notes.md', { kind: 'text' }],
  ])('recognizes %s by its content', async (_case, bytes, name, expected) => {
    const test = await buildTestApp();
    const document = await uploaded(test, bytes, name);
    expect(document).toEqual({ id: document.id, name, bytes: bytes.length, ...expected });
  });

  it('renders the first 10 pages of a scanned PDF as pictures, kept next to it, and counts them all', async () => {
    const test = await buildTestApp();
    const scan = buildPdf(Array.from({ length: 12 }, () => []));
    const document = await uploaded(test, scan, 'scan.pdf');
    expect(document).toEqual({
      id: document.id,
      name: 'scan.pdf',
      kind: 'pdf-scanned',
      bytes: scan.length,
      pages: 12,
    });
    const pages = Array.from({ length: 10 }, (_, i) => `${document.id}.${String(i + 1)}.jpg`);
    expect(filesIn(test.documentsDir)).toEqual([document.id, ...pages].sort());
    for (const name of pages) expect(mode(path.join(test.documentsDir, name))).toBe(0o600);
    expect(test.db.documents.pageImages(document.id).map(({ position }) => position)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(test.db.documents.parts(document.id)).toEqual([]);
  });

  it('keeps the pages drawn of a scan as JPEG without metadata, and leaves out those that are not JPEG', async () => {
    const withGps = buildJpeg({ width: 40, height: 30, before: [EXIF_WITH_GPS] });
    const { response, save } = await scannedApp([
      { position: 1, width: 40, height: 30, data: withGps },
      { position: 2, width: 10, height: 10, data: Buffer.from('pas un JPEG') },
      // Its size is the one its JPEG says, not the one the process answered.
      { position: 3, width: 1, height: 1, data: plainJpeg(16, 8) },
    ]);
    expect(response.statusCode).toBe(201);
    const [, , pages] = save.mock.calls[0] ?? [];
    expect(pages?.map(({ position, width, height }) => [position, width, height])).toEqual([
      [1, 40, 30],
      [3, 16, 8],
    ]);
    expect(pages?.[0]?.data.includes(FAKE_GPS)).toBe(false);
    expect(pages?.[0]?.data.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it('keeps a scan none of whose pages could be drawn, without any picture of a page', async () => {
    for (const pageImages of [[], [{ position: 1, width: 1, height: 1, data: Buffer.from('x') }]]) {
      const { response, save } = await scannedApp(pageImages);
      expect(response.statusCode).toBe(201);
      const [, document, pages] = save.mock.calls[0] ?? [];
      expect(document).toMatchObject({ kind: 'pdf-scanned', pages: 3 });
      expect(pages).toEqual([]);
    }
  });

  it('keeps a PDF without text or picture, a drawing alone, as a scan without any page drawn', async () => {
    const test = await buildTestApp();
    const drawing = buildPdf([[]], { vectorScans: true });
    const document = await uploaded(test, drawing, 'dessin.pdf');
    expect(document).toEqual({
      id: document.id,
      name: 'dessin.pdf',
      kind: 'pdf-scanned',
      bytes: drawing.length,
      pages: 1,
    });
    expect(filesIn(test.documentsDir)).toEqual([document.id]);
    expect(test.db.documents.pageImages(document.id)).toEqual([]);
  });

  it('names a document sent without a name « document »', async () => {
    const test = await buildTestApp();
    expect((await uploaded(test, Buffer.from('texte'), null)).name).toBe('document');
  });

  it(`takes a document of ${String(MAX_DOCUMENT_BYTES / 1024 / 1024)} MiB, and refuses one byte more (413)`, async () => {
    const test = await buildTestApp();
    const heaviest = Buffer.alloc(MAX_DOCUMENT_BYTES, 'a');
    expect((await upload(test, heaviest, 'long.txt')).statusCode).toBe(201);
    const response = await upload(test, Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 'a'), 'long.txt');
    expect(response.statusCode).toBe(413);
    expectError(response.json(), 'invalid_request', DOCUMENT_TOO_LARGE_MESSAGE);
  });

  it.each([
    ['an image', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]), 'photo.pdf'],
    ['an old Word document', buildCfb({ encrypted: false }), 'lettre.doc'],
    ['a ZIP of anything', buildZip({ 'photo.jpg': 'x' }), 'archive.zip'],
  ])('refuses %s, whatever its name (415)', async (_case, bytes, name) => {
    const test = await buildTestApp();
    const response = await upload(test, bytes, name);
    expect(response.statusCode).toBe(415);
    expectError(response.json(), 'invalid_request', DOCUMENT_UNSUPPORTED_MESSAGE);
    expect(test.db.documents.ids()).toEqual([]);
    expect(filesIn(test.documentsDir)).toEqual([]);
  });

  it.each([
    ['a PDF protected by a password', buildPdf([['x']], { encrypted: true }), PDF_PASSWORD_MESSAGE],
    [
      'an Office document protected by a password',
      buildCfb({ encrypted: true }),
      DOCUMENT_PASSWORD_MESSAGE,
    ],
    ['a damaged PDF', Buffer.from('%PDF-1.4\nrien'), DOCUMENT_UNREADABLE_MESSAGE],
    ['an empty file', Buffer.alloc(0), DOCUMENT_UNREADABLE_MESSAGE],
    [
      'a ZIP bomb',
      buildZip({
        '[Content_Types].xml': '<Types/>',
        'word/document.xml': new Uint8Array(EXTRACTION_LIMITS.maxUnzippedBytes + 1),
      }),
      DOCUMENT_TOO_COMPLEX_MESSAGE,
    ],
  ])('refuses %s, and says why (400)', async (_case, bytes, message) => {
    const test = await buildTestApp();
    const response = await upload(test, bytes, 'document');
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', message);
    expect(test.db.documents.ids()).toEqual([]);
  });

  it('refuses a body that is not sent as application/octet-stream (415)', async () => {
    const test = await buildTestApp();
    const response = await upload(test, '{"a":1}', 'a.json', 'application/json');
    expect(response.statusCode).toBe(415);
    expectError(
      response.json(),
      'invalid_request',
      'Le document doit être envoyé en application/octet-stream.',
    );
    const other = await upload(test, 'texte', 'a.txt', 'text/plain');
    expect(other.statusCode).toBe(415);
  });

  it('keeps the raw body to this route: the others refuse it (415)', async () => {
    const test = await buildTestApp();
    const response = await test.app.inject({
      method: 'POST',
      url: '/conversations',
      headers: { ...test.authHeaders, 'content-type': 'application/octet-stream' },
      payload: 'x',
    });
    expect(response.statusCode).toBe(415);
  });

  it('requires the access code', async () => {
    const test = await buildTestApp();
    const response = await test.app.inject({
      method: 'POST',
      url: '/documents',
      headers: { 'content-type': 'application/octet-stream' },
      payload: 'texte',
    });
    expect(response.statusCode).toBe(401);
  });

  it('takes 30 documents a minute at most (429)', async () => {
    const test = await buildTestApp();
    const text = Buffer.from('a');
    for (let i = 0; i < 30; i += 1) {
      expect((await upload(test, Buffer.alloc(0), 'a.txt')).statusCode).toBe(400);
    }
    const limited = await upload(test, text, 'a.txt');
    expect(limited.statusCode).toBe(429);
  });

  it('says in French that the disk is full (507)', async () => {
    const lines: string[] = [];
    const app = Fastify({
      logger: { level: 'error', stream: { write: (line: string) => lines.push(line) } },
    });
    onTestFinished(() => app.close());
    await registerCore(app, { rateLimitMax: 100, accessToken: TEST_TOKEN });
    const full = {
      save: () => Promise.reject(new DocumentFileError({ code: 'ENOSPC' })),
    } as unknown as Documents;
    const extractor: DocumentExtractor = {
      extract: () =>
        Promise.resolve({ ok: true, kind: 'text', mediaType: MEDIA_TYPES.text, parts: [] }),
    };
    await app.register(documentRoutes, { documents: full, extractor });
    const response = await app.inject({
      method: 'POST',
      url: '/documents',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/octet-stream',
      },
      payload: 'texte',
    });
    expect(response.statusCode).toBe(507);
    expectError(
      response.json(),
      'internal',
      "Le disque du serveur est plein : le document n'a pas pu être enregistré.",
    );
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toContainEqual(
      expect.objectContaining({ msg: 'document not stored', code: 'ENOSPC' }),
    );
  });

  it('asks to try again in a while when too many documents wait their turn (503)', async () => {
    const app = Fastify();
    onTestFinished(() => app.close());
    await registerCore(app, { rateLimitMax: 100, accessToken: TEST_TOKEN });
    const extractor: DocumentExtractor = {
      extract: () => Promise.resolve({ ok: false, reason: 'busy' }),
    };
    await app.register(documentRoutes, { documents: {} as Documents, extractor });
    const response = await app.inject({
      method: 'POST',
      url: '/documents',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/octet-stream',
      },
      payload: 'texte',
    });
    expect(response.statusCode).toBe(503);
    expectError(
      response.json(),
      'unavailable',
      'Murphy lit déjà plusieurs documents : réessaie dans un instant.',
    );
    expect(DOCUMENTS_BUSY_MESSAGE).toBe(
      'Murphy lit déjà plusieurs documents : réessaie dans un instant.',
    );
  });

  it('finds unreadable a document read as another format than its bytes say', async () => {
    const app = Fastify();
    onTestFinished(() => app.close());
    await registerCore(app, { rateLimitMax: 100, accessToken: TEST_TOKEN });
    // A text, that the extraction would say is a Word document.
    const extractor: DocumentExtractor = {
      extract: () =>
        Promise.resolve({ ok: true, kind: 'word', mediaType: MEDIA_TYPES.docx, parts: [] }),
    };
    await app.register(documentRoutes, { documents: {} as Documents, extractor });
    const response = await app.inject({
      method: 'POST',
      url: '/documents',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/octet-stream',
      },
      payload: 'texte',
    });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', DOCUMENT_UNREADABLE_MESSAGE);
  });

  it('gives up the reading as soon as the client leaves', async () => {
    const app = Fastify();
    onTestFinished(() => app.close());
    await registerCore(app, { rateLimitMax: 100, accessToken: TEST_TOKEN });
    let given: AbortSignal | undefined;
    const extractor: DocumentExtractor = {
      extract: (_bytes, _name, signal) =>
        new Promise((_resolve, reject) => {
          given = signal;
          signal?.addEventListener('abort', () => {
            reject(signal.reason as Error);
          });
        }),
    };
    await app.register(documentRoutes, { documents: {} as Documents, extractor });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const request = http.request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/documents',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/octet-stream',
      },
    });
    request.on('error', () => undefined);
    request.end('texte');
    await vi.waitFor(() => {
      expect(given).toBeDefined();
    });
    expect(given?.aborted).toBe(false);
    request.destroy();
    await vi.waitFor(() => {
      expect(given?.aborted).toBe(true);
    });
  });

  it('writes nothing of the document in the log', async () => {
    const lines: string[] = [];
    const test = await buildTestApp({
      logLevel: 'info',
      loggerStream: { write: (line) => lines.push(line) },
    });
    const document = await uploaded(
      test,
      Buffer.from('Le code secret zqxjkv.'),
      'secret zqxjkv.txt',
    );
    await test.app.inject({
      method: 'GET',
      url: `/documents/${document.id}`,
      headers: test.authHeaders,
    });
    expect(lines.join('\n')).not.toContain('zqxjkv');
  });
});

describe('GET /documents/:id', () => {
  it('serves the file as it came, with its type and name, privately cached for good', async () => {
    const test = await buildTestApp();
    const pdf = buildPdf([['Bonjour']]);
    const document = await uploaded(test, pdf, 'Résumé "final".pdf');
    const response = await test.app.inject({
      method: 'GET',
      url: `/documents/${document.id}`,
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(pdf);
    expect(response.headers['content-type']).toBe('application/pdf');
    expect(response.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-disposition']).toBe(
      `attachment; filename="R_sum_ _final_.pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9%20%22final%22.pdf`,
    );
  });

  it('serves a text with its charset', async () => {
    const test = await buildTestApp();
    const document = await uploaded(test, Buffer.from('a;b\n'), 'a.csv');
    const response = await test.app.inject({
      method: 'GET',
      url: `/documents/${document.id}`,
      headers: test.authHeaders,
    });
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
  });

  it('answers 404 for an unknown document, and for one whose file is gone', async () => {
    const test = await buildTestApp();
    const document = await uploaded(test, Buffer.from('texte'), 'a.txt');
    fs.rmSync(path.join(test.documentsDir, document.id));
    for (const id of [UNKNOWN_ID, document.id]) {
      const response = await test.app.inject({
        method: 'GET',
        url: `/documents/${id}`,
        headers: test.authHeaders,
      });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', 'Document introuvable.');
    }
  });

  it('refuses a malformed id (400), and requires the access code', async () => {
    const test = await buildTestApp();
    const malformed = await test.app.inject({
      method: 'GET',
      url: '/documents/..%2F..%2Fmurphy.sqlite',
      headers: test.authHeaders,
    });
    expect(malformed.statusCode).toBe(400);
    expectError(malformed.json(), 'invalid_request', 'Identifiant de document invalide.');
    const anonymous = await test.app.inject({ method: 'GET', url: `/documents/${UNKNOWN_ID}` });
    expect(anonymous.statusCode).toBe(401);
  });
});

describe('the documents attached to nothing', () => {
  it('are erased once an hour old, row, text and file; an attached document stays', async () => {
    let clock = 0;
    const documentTimers = manualTimers();
    const test = await buildTestApp({ documentTimers, dbOptions: { now: () => clock } });
    const loose = await uploaded(test, Buffer.from('a'), 'a.txt');
    const kept = await uploaded(test, Buffer.from('b'), 'b.txt');
    test.db.documents.attach(kept.id, userMessage(test), 0);
    clock = UNATTACHED_TTL_MS;
    documentTimers.advance(10 * MINUTE);
    await vi.waitFor(() => {
      expect(filesIn(test.documentsDir)).toEqual([kept.id]);
    });
    expect(test.db.documents.ids()).toEqual([kept.id]);
    expect(test.db.documents.parts(loose.id)).toEqual([]);
  });

  it('lose, at startup, the files without a row and the temporary ones', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-docs-'));
    onTestFinished(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });
    const documentsDir = path.join(root, 'documents');
    fs.mkdirSync(documentsDir);
    const stray = '00000000-0000-4000-8000-0000000000aa';
    fs.writeFileSync(path.join(documentsDir, stray), 'x');
    fs.writeFileSync(path.join(documentsDir, `${stray}.tmp`), 'x');
    fs.writeFileSync(path.join(documentsDir, 'notes.txt'), 'not ours');
    await buildTestApp({ documentsDir });
    expect(filesIn(documentsDir)).toEqual(['notes.txt']);
    expect(mode(documentsDir)).toBe(0o700);
  });
});

describe('deleting a conversation', () => {
  it('erases its documents, rows, text and files, and no other', async () => {
    const test = await buildTestApp();
    const conversationId = test.db.conversations.create().id;
    const first = await uploaded(test, Buffer.from('un'), 'un.txt');
    const elsewhere = await uploaded(test, Buffer.from('deux'), 'deux.txt');
    const loose = await uploaded(test, Buffer.from('trois'), 'trois.txt');
    test.db.documents.attach(first.id, userMessage(test, conversationId), 0);
    test.db.documents.attach(elsewhere.id, userMessage(test), 0);
    const response = await test.app.inject({
      method: 'DELETE',
      url: `/conversations/${conversationId}`,
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(204);
    expect(test.db.documents.ids().sort()).toEqual([elsewhere.id, loose.id].sort());
    expect(test.db.documents.parts(first.id)).toEqual([]);
    expect(filesIn(test.documentsDir)).toEqual([elsewhere.id, loose.id].sort());
  });

  it('erases the pages rendered of its scanned PDFs', async () => {
    const test = await buildTestApp();
    const conversationId = test.db.conversations.create().id;
    const scan = await uploaded(test, buildPdf([[], []]), 'scan.pdf');
    test.db.documents.attach(scan.id, userMessage(test, conversationId), 0);
    expect(filesIn(test.documentsDir)).toHaveLength(3);
    const response = await test.app.inject({
      method: 'DELETE',
      url: `/conversations/${conversationId}`,
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(204);
    expect(filesIn(test.documentsDir)).toEqual([]);
  });
});
