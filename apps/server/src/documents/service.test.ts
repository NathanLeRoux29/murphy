import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createDb } from '../db/client.js';
import type { NewDocument } from '../db/documents.js';
import { migrationsFolder } from '../../test/helpers.js';
import { manualTimers } from '../../test/timers.js';
import {
  createDocumentFiles,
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

  function documents(files = createDocumentFiles(dir)) {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    const service = createDocuments({
      db,
      files,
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
    expect(Object.keys(service).sort()).toEqual(['close', 'eraseFiles', 'open', 'save', 'start']);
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
