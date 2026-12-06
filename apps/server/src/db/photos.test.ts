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
    });
    expect(db.photos.get(photo.id)).toEqual(photo);
    expect(db.photos.get(UNKNOWN_ID)).toBeUndefined();
  });

  it('attaches a photo to a message once only', () => {
    const photo = db.photos.create(SIZE);
    const messageId = userMessage();
    expect(db.photos.attach(photo.id, messageId)).toBe(true);
    expect(db.photos.get(photo.id)?.messageId).toBe(messageId);
    expect(db.photos.attach(photo.id, userMessage())).toBe(false);
    expect(db.photos.get(photo.id)?.messageId).toBe(messageId);
    expect(db.photos.attach(UNKNOWN_ID, messageId)).toBe(false);
  });

  it('refuses to attach a photo to an unknown message: the foreign key throws', () => {
    const photo = db.photos.create(SIZE);
    expect(() => db.photos.attach(photo.id, UNKNOWN_ID)).toThrow();
    expect(db.photos.get(photo.id)?.messageId).toBeNull();
  });

  it('lists the photos attached to nothing, with their age', () => {
    const old = db.photos.create(SIZE);
    clock = 5_000;
    const recent = db.photos.create(SIZE);
    db.photos.attach(db.photos.create(SIZE).id, userMessage());
    clock = 6_000;
    expect(db.photos.listUnattached()).toEqual([
      { id: old.id, ageMs: 5_000 },
      { id: recent.id, ageMs: 1_000 },
    ]);
  });

  it('removes a photo attached to nothing, never one attached since', () => {
    const loose = db.photos.create(SIZE);
    const attached = db.photos.create(SIZE);
    db.photos.attach(attached.id, userMessage());
    expect(db.photos.removeIfUnattached(loose.id)).toBe(true);
    expect(db.photos.removeIfUnattached(attached.id)).toBe(false);
    expect(db.photos.removeIfUnattached(UNKNOWN_ID)).toBe(false);
    expect(db.photos.get(loose.id)).toBeUndefined();
    expect(db.photos.get(attached.id)).toBeDefined();
  });

  it('removes any photo by its id', () => {
    const photo = db.photos.create(SIZE);
    db.photos.attach(photo.id, userMessage());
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
    db.photos.attach(first.id, userMessage(conversationId));
    db.photos.attach(second.id, userMessage(conversationId));
    db.photos.attach(elsewhere.id, userMessage());
    expect(db.photos.ids().sort()).toEqual([first.id, second.id, elsewhere.id, loose.id].sort());
    expect(db.photos.idsInConversation(conversationId).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    expect(db.photos.idsInConversation(UNKNOWN_ID)).toEqual([]);
  });

  it('loses the rows of a conversation deleted, its messages with them', () => {
    const conversationId = db.conversations.create().id;
    const photo = db.photos.create(SIZE);
    db.photos.attach(photo.id, userMessage(conversationId));
    const loose = db.photos.create(SIZE);
    db.conversations.remove(conversationId);
    expect(db.photos.ids()).toEqual([loose.id]);
  });
});
