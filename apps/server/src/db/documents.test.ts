import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';
import type { NewDocument } from './documents';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

const CONTRACT: NewDocument = {
  name: 'contrat-location-2026.pdf',
  kind: 'pdf',
  mediaType: 'application/pdf',
  bytes: 1234,
  pages: 3,
  parts: [
    { position: 1, text: 'Contrat de location entre les soussignés.' },
    { position: 3, text: 'Article 4 : le préavis est de trois mois.' },
  ],
};

/** A scanned PDF of 14 pages: no text, its first pages rendered as pictures. */
const SCAN: NewDocument = {
  name: 'scan-bail.pdf',
  kind: 'pdf-scanned',
  mediaType: 'application/pdf',
  bytes: 5678,
  pages: 14,
  parts: [],
  pageImages: [
    { position: 1, width: 1131, height: 1600, bytes: 120_000 },
    { position: 2, width: 1131, height: 1600, bytes: 98_000 },
  ],
};

const BUDGET: NewDocument = {
  name: 'budget.xlsx',
  kind: 'sheet',
  mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  bytes: 99,
  sheets: 2,
  parts: [
    {
      position: 1,
      title: 'Dépenses',
      text: '| Poste | Montant |\n| --- | --- |\n| Électricité | 80 |',
    },
    { position: 2, title: 'Notes', text: 'Préavis du fournisseur.' },
  ],
};

describe('DocumentStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    db = createDb(':memory:', { migrationsFolder, now: () => clock, newId: makeIds() });
  });
  afterEach(() => {
    db.close();
  });

  /** A message of the owner in a new conversation, unless given one. */
  function userMessage(conversationId = db.conversations.create().id): string {
    return db.messages.append({
      conversationId,
      role: 'user',
      content: 'Lis ça',
      status: 'complete',
    }).id;
  }

  it('creates a document attached to nothing, its parts with it, with an id drawn by the server', () => {
    const document = db.documents.create(CONTRACT);
    expect(document).toEqual({
      id: expect.any(String) as unknown,
      messageId: null,
      name: 'contrat-location-2026.pdf',
      kind: 'pdf',
      mediaType: 'application/pdf',
      bytes: 1234,
      pages: 3,
      sheets: null,
      createdAt: 1_000,
      position: null,
    });
    expect(db.documents.get(document.id)).toEqual(document);
    expect(db.documents.get(UNKNOWN_ID)).toBeUndefined();
    expect(db.documents.parts(document.id)).toEqual([
      { position: 1, title: null, text: 'Contrat de location entre les soussignés.' },
      { position: 3, title: null, text: 'Article 4 : le préavis est de trois mois.' },
    ]);
    expect(db.documents.parts(UNKNOWN_ID)).toEqual([]);
  });

  it('keeps nothing of a document whose parts cannot be written', () => {
    const twice = { ...CONTRACT, parts: [...CONTRACT.parts, { position: 1, text: 'encore' }] };
    expect(() => db.documents.create(twice)).toThrow();
    expect(db.documents.ids()).toEqual([]);
  });

  it('keeps the pages of a scanned PDF rendered as pictures, in their order', () => {
    const document = db.documents.create(SCAN);
    expect(document).toMatchObject({ kind: 'pdf-scanned', pages: 14 });
    expect(db.documents.pageImages(document.id)).toEqual([
      { position: 1, width: 1131, height: 1600, bytes: 120_000 },
      { position: 2, width: 1131, height: 1600, bytes: 98_000 },
    ]);
    expect(db.documents.pageImages(db.documents.create(CONTRACT).id)).toEqual([]);
    expect(db.documents.pageImages(UNKNOWN_ID)).toEqual([]);
  });

  it('keeps nothing of a document whose pages cannot be written', () => {
    const image = { position: 1, width: 10, height: 10, bytes: 10 };
    expect(() => db.documents.create({ ...SCAN, pageImages: [image, image] })).toThrow();
    expect(db.documents.ids()).toEqual([]);
  });

  it('lets the pages of a document go with it, however it goes', () => {
    const purged = db.documents.create(SCAN);
    const removed = db.documents.create(SCAN);
    const conversationId = db.conversations.create().id;
    const withConversation = db.documents.create(SCAN);
    db.documents.attach(withConversation.id, userMessage(conversationId), 0);
    db.documents.removeIfUnattached(purged.id);
    db.documents.remove(removed.id);
    db.conversations.remove(conversationId);
    for (const { id } of [purged, removed, withConversation]) {
      expect(db.documents.pageImages(id)).toEqual([]);
    }
  });

  it('attaches a document to a message once only', () => {
    const document = db.documents.create(CONTRACT);
    const messageId = userMessage();
    expect(db.documents.attach(document.id, messageId, 0)).toBe(true);
    expect(db.documents.get(document.id)).toMatchObject({ messageId, position: 0 });
    expect(db.documents.attach(document.id, userMessage(), 1)).toBe(false);
    expect(db.documents.attach(UNKNOWN_ID, messageId, 0)).toBe(false);
  });

  it('lists the documents attached to nothing, the oldest first, with their age', () => {
    const old = db.documents.create(CONTRACT);
    clock = 5_000;
    const recent = db.documents.create(BUDGET);
    db.documents.attach(db.documents.create(CONTRACT).id, userMessage(), 0);
    clock = 9_000;
    expect(db.documents.listUnattached()).toEqual([
      { id: old.id, ageMs: 8_000 },
      { id: recent.id, ageMs: 4_000 },
    ]);
  });

  it('removes a document still attached to nothing, never one taken since', () => {
    const free = db.documents.create(CONTRACT);
    const taken = db.documents.create(BUDGET);
    db.documents.attach(taken.id, userMessage(), 0);
    expect(db.documents.removeIfUnattached(taken.id)).toBe(false);
    expect(db.documents.removeIfUnattached(free.id)).toBe(true);
    expect(db.documents.removeIfUnattached(free.id)).toBe(false);
    expect(db.documents.ids()).toEqual([taken.id]);
    expect(db.documents.parts(free.id)).toEqual([]);
  });

  it('removes any document, and its parts', () => {
    const document = db.documents.create(CONTRACT);
    db.documents.attach(document.id, userMessage(), 0);
    expect(db.documents.remove(document.id)).toBe(true);
    expect(db.documents.remove(document.id)).toBe(false);
    expect(db.documents.parts(document.id)).toEqual([]);
  });

  it('lists the documents of a conversation, and lets them go with it', () => {
    const conversationId = db.conversations.create().id;
    const first = db.documents.create(CONTRACT);
    const second = db.documents.create(BUDGET);
    const elsewhere = db.documents.create(CONTRACT);
    db.documents.attach(first.id, userMessage(conversationId), 0);
    db.documents.attach(second.id, userMessage(conversationId), 0);
    db.documents.attach(elsewhere.id, userMessage(), 0);
    expect(db.documents.idsInConversation(conversationId).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    expect(db.conversations.remove(conversationId)).toBe(true);
    expect(db.documents.ids()).toEqual([elsewhere.id]);
    expect(db.documents.parts(first.id)).toEqual([]);
  });

  it('lists the documents of each message of a conversation, in the order of attachment', () => {
    const conversationId = db.conversations.create().id;
    const first = userMessage(conversationId);
    const second = userMessage(conversationId);
    const contract = db.documents.create(CONTRACT);
    const budget = db.documents.create(BUDGET);
    const notes = db.documents.create({
      name: 'notes.txt',
      kind: 'text',
      mediaType: 'text/plain; charset=utf-8',
      bytes: 12,
      parts: [{ position: 1, text: 'Des notes.' }],
    });
    // Sent budget then contract: the order of the message, not that of the uploads.
    db.documents.attach(budget.id, first, 2);
    db.documents.attach(contract.id, first, 3);
    db.documents.attach(notes.id, second, 0);
    db.documents.attach(db.documents.create(CONTRACT).id, userMessage(), 0);
    db.documents.create(BUDGET);

    expect(db.documents.byConversation(conversationId)).toEqual(
      new Map([
        [
          first,
          [
            { id: budget.id, name: 'budget.xlsx', kind: 'sheet', bytes: 99, sheets: 2 },
            {
              id: contract.id,
              name: 'contrat-location-2026.pdf',
              kind: 'pdf',
              bytes: 1234,
              pages: 3,
            },
          ],
        ],
        [second, [{ id: notes.id, name: 'notes.txt', kind: 'text', bytes: 12 }]],
      ]),
    );
    expect(db.documents.byConversation(UNKNOWN_ID)).toEqual(new Map());
  });

  describe('search', () => {
    it('finds the words of a conversation’s documents, accents and case ignored, with the passage and its part', () => {
      const conversationId = db.conversations.create().id;
      const contract = db.documents.create(CONTRACT);
      const budget = db.documents.create(BUDGET);
      db.documents.attach(contract.id, userMessage(conversationId), 0);
      db.documents.attach(budget.id, userMessage(conversationId), 0);
      const found = db.documents.search(conversationId, 'PREAVIS', 10);
      expect(found).toHaveLength(2);
      expect(found).toContainEqual({
        documentId: contract.id,
        name: 'contrat-location-2026.pdf',
        position: 3,
        title: null,
        excerpt: 'Article 4 : le préavis est de trois mois.',
      });
      expect(found).toContainEqual(
        expect.objectContaining({ documentId: budget.id, position: 2, title: 'Notes' }),
      );
    });

    it('finds the name of a sheet too', () => {
      const conversationId = db.conversations.create().id;
      const budget = db.documents.create(BUDGET);
      db.documents.attach(budget.id, userMessage(conversationId), 0);
      expect(db.documents.search(conversationId, 'dépenses', 10)).toEqual([
        expect.objectContaining({ documentId: budget.id, position: 1 }),
      ]);
    });

    it('never finds the documents of another conversation, nor those attached to nothing', () => {
      const conversationId = db.conversations.create().id;
      db.documents.create(CONTRACT);
      db.documents.attach(db.documents.create(CONTRACT).id, userMessage(), 0);
      expect(db.documents.search(conversationId, 'préavis', 10)).toEqual([]);
    });

    it('falls back on any keyword, and finds nothing without one', () => {
      const conversationId = db.conversations.create().id;
      const contract = db.documents.create(CONTRACT);
      db.documents.attach(contract.id, userMessage(conversationId), 0);
      expect(db.documents.search(conversationId, 'préavis licenciement', 10)).toEqual([
        expect.objectContaining({ position: 3 }),
      ]);
      expect(db.documents.search(conversationId, ' " * ( ', 10)).toEqual([]);
    });

    it('searches one document of the conversation only, when given', () => {
      const conversationId = db.conversations.create().id;
      const contract = db.documents.create(CONTRACT);
      const budget = db.documents.create(BUDGET);
      db.documents.attach(contract.id, userMessage(conversationId), 0);
      db.documents.attach(budget.id, userMessage(conversationId), 0);
      expect(db.documents.search(conversationId, 'préavis', 10, budget.id)).toEqual([
        expect.objectContaining({ documentId: budget.id, position: 2 }),
      ]);
      const elsewhere = db.documents.create(CONTRACT);
      db.documents.attach(elsewhere.id, userMessage(), 0);
      expect(db.documents.search(conversationId, 'préavis', 10, elsewhere.id)).toEqual([]);
    });

    it('keeps the limit', () => {
      const conversationId = db.conversations.create().id;
      const budget = db.documents.create(BUDGET);
      db.documents.attach(budget.id, userMessage(conversationId), 0);
      db.documents.attach(db.documents.create(CONTRACT).id, userMessage(conversationId), 0);
      expect(db.documents.search(conversationId, 'préavis', 1)).toHaveLength(1);
    });
  });
});

/** A database on disk is slow to create on a busy machine. */
const DISK_DB_TIMEOUT_MS = 20_000;

describe('DocumentStore on a file', { timeout: DISK_DB_TIMEOUT_MS }, () => {
  let dir: string;
  let file: string;
  let db: Db;
  const raws: Database.Database[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-documents-'));
    file = path.join(dir, 'murphy.sqlite');
    db = createDb(file, { migrationsFolder });
  }, DISK_DB_TIMEOUT_MS);
  afterEach(() => {
    for (const raw of raws.splice(0)) raw.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** How many parts the index holds, read through a second handle on the file. */
  function indexedParts(): number {
    const raw = new Database(file);
    raws.push(raw);
    const row = raw.prepare('SELECT count(*) AS n FROM document_parts_fts').get() as { n: number };
    return row.n;
  }

  /** Whether the database file or its write-ahead log holds `marker`. */
  function stored(marker: string): boolean {
    return [file, `${file}-wal`]
      .filter((candidate) => fs.existsSync(candidate))
      .some((candidate) => fs.readFileSync(candidate).includes(Buffer.from(marker)));
  }

  /** A document whose text holds a word found nowhere else. */
  const secret = (word: string): NewDocument => ({
    ...CONTRACT,
    parts: [{ position: 1, text: `Le code est ${word}.` }],
  });

  it('indexes the parts of each document, and forgets them by any way they go', () => {
    const conversationId = db.conversations.create().id;
    const message = db.messages.append({
      conversationId,
      role: 'user',
      content: 'Lis',
      status: 'complete',
    });
    db.documents.attach(db.documents.create(CONTRACT).id, message.id, 0);
    const free = db.documents.create(BUDGET);
    const removed = db.documents.create(CONTRACT);
    expect(indexedParts()).toBe(6);
    db.documents.remove(removed.id);
    expect(indexedParts()).toBe(4);
    db.documents.removeIfUnattached(free.id);
    expect(indexedParts()).toBe(2);
    db.conversations.remove(conversationId);
    expect(indexedParts()).toBe(0);
  });

  it('leaves no trace of the text of a document removed, nor of one purged', () => {
    const removed = db.documents.create(secret('zqxjkvretire'));
    const purged = db.documents.create(secret('zqxjkvpurge'));
    expect(stored('zqxjkvretire')).toBe(true);
    db.documents.remove(removed.id);
    expect(stored('zqxjkvretire')).toBe(false);
    db.documents.removeIfUnattached(purged.id);
    expect(stored('zqxjkvpurge')).toBe(false);
  });
});
