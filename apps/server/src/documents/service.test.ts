import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { PURGE_INTERVAL_MS, UNATTACHED_TTL_MS } from '../attachments/service.js';

import { createDb } from '../db/client.js';
import type { NewDocument } from '../db/documents.js';
import { migrationsFolder } from '../../test/helpers.js';
import { manualTimers } from '../../test/timers.js';
import { plainJpeg } from '../../test/jpeg.js';
import type { RenderedPage } from './rendering.js';
import {
  createDocumentFiles,
  createDocumentPageFiles,
  createDocuments,
  DocumentFileError,
  documentsDirFor,
} from './service.js';

const TEXT: NewDocument = {
  name: 'notes.txt',
  kind: 'text',
  mediaType: 'text/plain; charset=utf-8',
  bytes: 5,
  parts: [{ position: 1, text: 'notes' }],
};

const SCAN: NewDocument = {
  name: 'scan.pdf',
  kind: 'pdf-scanned',
  mediaType: 'application/pdf',
  bytes: 3,
  pages: 14,
  parts: [],
};

/** A page rendered, its JPEG tiny. */
function page(position: number): RenderedPage {
  return { position, width: 16 + position, height: 8, data: plainJpeg(16 + position, 8) };
}

function mode(file: string): number {
  return fs.statSync(file).mode & 0o777;
}

describe('documentsDirFor', () => {
  it('puts the documents in a folder next to the database, named after it', () => {
    expect(documentsDirFor(path.join('data', 'murphy.sqlite'))).toBe(
      path.join('data', 'murphy.documents'),
    );
  });
});

describe('Documents', () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-documents-'));
    dir = path.join(root, 'documents');
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function documents(files = createDocumentFiles(dir), pageFiles = createDocumentPageFiles(dir)) {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    const service = createDocuments({
      db,
      files,
      pageFiles,
      timers: manualTimers(),
      log: { info: () => undefined, warn: () => undefined },
    });
    onTestFinished(() => {
      service.close();
    });
    return { db, service };
  }

  it('stores a document named by its id alone, readable by the server alone', async () => {
    const { db, service } = documents();
    await service.start();
    const document = await service.save(Buffer.from('notes'), TEXT);
    expect(fs.readdirSync(dir)).toEqual([document.id]);
    expect(mode(path.join(dir, document.id))).toBe(0o600);
    expect(mode(dir)).toBe(0o700);
    expect(await service.open(document.id)).toEqual({
      document,
      data: Buffer.from('notes'),
    });
    expect(db.documents.parts(document.id)).toEqual([{ position: 1, title: null, text: 'notes' }]);
  });

  it('gives a document with its row only (`open`), never its file alone', () => {
    const { service } = documents();
    expect(Object.keys(service).sort()).toEqual([
      'close',
      'eraseFiles',
      'open',
      'pageImage',
      'pageImages',
      'save',
      'start',
    ]);
  });

  it('stores the pages of a scanned PDF next to it, readable by the server alone', async () => {
    const { db, service } = documents();
    await service.start();
    const document = await service.save(Buffer.from('pdf'), SCAN, [page(1), page(2)]);
    expect(fs.readdirSync(dir).sort()).toEqual(
      [document.id, `${document.id}.1.jpg`, `${document.id}.2.jpg`].sort(),
    );
    expect(mode(path.join(dir, `${document.id}.2.jpg`))).toBe(0o600);
    expect(db.documents.pageImages(document.id)).toEqual([
      { position: 1, width: 17, height: 8, bytes: page(1).data.length },
      { position: 2, width: 18, height: 8, bytes: page(2).data.length },
    ]);
    expect(await service.pageImages(document.id)).toEqual([
      { position: 1, width: 17, height: 8, data: page(1).data },
      { position: 2, width: 18, height: 8, data: page(2).data },
    ]);
    expect(await service.pageImage(document.id, 2)).toEqual(page(2).data);
    expect(await service.pageImage(document.id, 3)).toBeUndefined();
    expect(await service.pageImage('00000000-0000-4000-8000-0000000000ff', 1)).toBeUndefined();
  });

  it('gives the pages whose file is still there only', async () => {
    const { service } = documents();
    await service.start();
    const document = await service.save(Buffer.from('pdf'), SCAN, [page(1), page(2)]);
    fs.rmSync(path.join(dir, `${document.id}.1.jpg`));
    expect((await service.pageImages(document.id)).map(({ position }) => position)).toEqual([2]);
    expect(await service.pageImage(document.id, 1)).toBeUndefined();
  });

  it('erases the pages with their document', async () => {
    const { db, service } = documents();
    await service.start();
    const document = await service.save(Buffer.from('pdf'), SCAN, [page(1), page(2)]);
    const kept = await service.save(Buffer.from('pdf'), SCAN, [page(1)]);
    db.documents.remove(document.id);
    await service.eraseFiles([document.id]);
    expect(fs.readdirSync(dir).sort()).toEqual([kept.id, `${kept.id}.1.jpg`].sort());
  });

  it('erases the pages of a document purged, attached to nothing for an hour', async () => {
    let clock = 1_000;
    const db = createDb(':memory:', { migrationsFolder, now: () => clock });
    onTestFinished(() => {
      db.close();
    });
    const timers = manualTimers();
    const service = createDocuments({
      db,
      files: createDocumentFiles(dir),
      pageFiles: createDocumentPageFiles(dir),
      timers,
      log: { info: () => undefined, warn: () => undefined },
    });
    onTestFinished(() => {
      service.close();
    });
    await service.start();
    await service.save(Buffer.from('pdf'), SCAN, [page(1), page(2)]);
    clock += UNATTACHED_TTL_MS;
    timers.advance(PURGE_INTERVAL_MS);
    await vi.waitFor(() => {
      expect(fs.readdirSync(dir)).toEqual([]);
    });
  });

  it('erases, at startup, the pages without a document and the temporary ones', async () => {
    const { db, service } = documents();
    fs.mkdirSync(dir, { recursive: true });
    const gone = '00000000-0000-4000-8000-0000000000aa';
    fs.writeFileSync(path.join(dir, `${gone}.1.jpg`), 'x');
    fs.writeFileSync(path.join(dir, `${gone}.3.jpg.tmp`), 'x');
    const kept = db.documents.create({ ...SCAN, pageImages: [] });
    fs.writeFileSync(path.join(dir, kept.id), 'pdf');
    fs.writeFileSync(path.join(dir, `${kept.id}.1.jpg`), 'x');
    // Another name: left alone.
    fs.writeFileSync(path.join(dir, 'notes.jpg'), 'x');
    await service.start();
    expect(fs.readdirSync(dir).sort()).toEqual([kept.id, `${kept.id}.1.jpg`, 'notes.jpg'].sort());
  });

  it('keeps nothing of a scanned PDF whose pages cannot be written', async () => {
    const full = {
      ...createDocumentPageFiles(dir),
      write: () => Promise.reject(new DocumentFileError({ code: 'ENOSPC' })),
    };
    const { db, service } = documents(createDocumentFiles(dir), full);
    await service.start();
    const failure = await service
      .save(Buffer.from('pdf'), SCAN, [page(1)])
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DocumentFileError);
    expect(db.documents.ids()).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('opens nothing for an unknown document, nor for one whose file is gone', async () => {
    const { service } = documents();
    await service.start();
    const document = await service.save(Buffer.from('notes'), TEXT);
    fs.rmSync(path.join(dir, document.id));
    expect(await service.open(document.id)).toBeUndefined();
    expect(await service.open('00000000-0000-4000-8000-0000000000ff')).toBeUndefined();
  });

  it('keeps no row, nor text, of a document whose file cannot be written', async () => {
    const { db, service } = documents();
    // No folder: the write fails.
    const failure = await service.save(Buffer.from('notes'), TEXT).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DocumentFileError);
    expect((failure as DocumentFileError).code).toBe('ENOENT');
    expect((failure as DocumentFileError).message).not.toContain(root);
    expect(db.documents.ids()).toEqual([]);
  });
});
