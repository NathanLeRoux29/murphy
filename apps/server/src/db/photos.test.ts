import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const SIZE = { width: 640, height: 480, bytes: 1234 };

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

describe('PhotoStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    db = createDb(':memory:', { migrationsFolder, now: () => clock, newId: makeIds() });
  });
  afterEach(() => {
    db.close();
  });

  /** A message of the owner in a new conversation. */
  function userMessage(conversationId = db.conversations.create().id): string {
    return db.messages.append({
      conversationId,
      role: 'user',
      content: 'Regarde',
      status: 'complete',
    }).id;
  }

  it('creates a photo attached to nothing, with an id drawn by the server', () => {
    const photo = db.photos.create(SIZE);
    expect(photo).toEqual({
      id: expect.any(String) as unknown,
      messageId: null,
      ...SIZE,
      createdAt: 1_000,
      position: null,
    });
    expect(db.photos.get(photo.id)).toEqual(photo);
    expect(db.photos.get(UNKNOWN_ID)).toBeUndefined();
  });

  it('attaches a photo to a message once only', () => {
    const photo = db.photos.create(SIZE);
    const messageId = userMessage();
    expect(db.photos.attach(photo.id, messageId, 0)).toBe(true);
    expect(db.photos.get(photo.id)).toMatchObject({ messageId, position: 0 });
    expect(db.photos.attach(photo.id, userMessage(), 0)).toBe(false);
    expect(db.photos.get(photo.id)?.messageId).toBe(messageId);
    expect(db.photos.attach(UNKNOWN_ID, messageId, 0)).toBe(false);
  });

  it('refuses to attach a photo to an unknown message: the foreign key throws', () => {
    const photo = db.photos.create(SIZE);
    expect(() => db.photos.attach(photo.id, UNKNOWN_ID, 0)).toThrow();
    expect(db.photos.get(photo.id)?.messageId).toBeNull();
  });

  it('lists the photos attached to nothing, with their age', () => {
    const old = db.photos.create(SIZE);
    clock = 5_000;
    const recent = db.photos.create(SIZE);
    db.photos.attach(db.photos.create(SIZE).id, userMessage(), 0);
    clock = 6_000;
    expect(db.photos.listUnattached()).toEqual([
      { id: old.id, ageMs: 5_000 },
      { id: recent.id, ageMs: 1_000 },
    ]);
  });

  it('removes a photo attached to nothing, never one attached since', () => {
    const loose = db.photos.create(SIZE);
    const attached = db.photos.create(SIZE);
    db.photos.attach(attached.id, userMessage(), 0);
    expect(db.photos.removeIfUnattached(loose.id)).toBe(true);
    expect(db.photos.removeIfUnattached(attached.id)).toBe(false);
    expect(db.photos.removeIfUnattached(UNKNOWN_ID)).toBe(false);
    expect(db.photos.get(loose.id)).toBeUndefined();
    expect(db.photos.get(attached.id)).toBeDefined();
  });

  it('removes any photo by its id', () => {
    const photo = db.photos.create(SIZE);
    db.photos.attach(photo.id, userMessage(), 0);
    expect(db.photos.remove(photo.id)).toBe(true);
    expect(db.photos.remove(photo.id)).toBe(false);
    expect(db.photos.ids()).toEqual([]);
  });

  it('lists every id, and those of a conversation', () => {
    const conversationId = db.conversations.create().id;
    const first = db.photos.create(SIZE);
    const second = db.photos.create(SIZE);
    const elsewhere = db.photos.create(SIZE);
    const loose = db.photos.create(SIZE);
    db.photos.attach(first.id, userMessage(conversationId), 0);
    db.photos.attach(second.id, userMessage(conversationId), 0);
    db.photos.attach(elsewhere.id, userMessage(), 0);
    expect(db.photos.ids().sort()).toEqual([first.id, second.id, elsewhere.id, loose.id].sort());
    expect(db.photos.idsInConversation(conversationId).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    expect(db.photos.idsInConversation(UNKNOWN_ID)).toEqual([]);
  });

  it('lists the photos of each message of a conversation, in the order given at attachment', () => {
    const conversationId = db.conversations.create().id;
    const first = userMessage(conversationId);
    const second = userMessage(conversationId);
    const a = db.photos.create({ width: 1, height: 2, bytes: 3 });
    const b = db.photos.create({ width: 4, height: 5, bytes: 6 });
    const c = db.photos.create(SIZE);
    const d = db.photos.create(SIZE);
    // Sent b, c, a: the order of the message, not that of the uploads.
    db.photos.attach(b.id, first, 0);
    db.photos.attach(c.id, first, 1);
    db.photos.attach(a.id, first, 2);
    db.photos.attach(d.id, second, 0);
    db.photos.attach(db.photos.create(SIZE).id, userMessage(), 0);
    db.photos.create(SIZE);

    expect(db.photos.byConversation(conversationId)).toEqual(
      new Map([
        [
          first,
          [
            { id: b.id, width: 4, height: 5 },
            { id: c.id, width: 640, height: 480 },
            { id: a.id, width: 1, height: 2 },
          ],
        ],
        [second, [{ id: d.id, width: 640, height: 480 }]],
      ]),
    );
    expect(db.photos.byConversation(UNKNOWN_ID)).toEqual(new Map());
  });

  it('loses the rows of a conversation deleted, its messages with them', () => {
    const conversationId = db.conversations.create().id;
    const photo = db.photos.create(SIZE);
    db.photos.attach(photo.id, userMessage(conversationId), 0);
    const loose = db.photos.create(SIZE);
    db.conversations.remove(conversationId);
    expect(db.photos.ids()).toEqual([loose.id]);
  });
});
