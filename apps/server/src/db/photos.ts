import { and, asc, eq, isNull } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { messages, photos } from './schema';

/** A photo as stored: its file is named by its id, in the photos folder. */
export interface StoredPhoto {
  id: string;
  /** The message that took it; `null` until then. */
  messageId: string | null;
  width: number;
  height: number;
  bytes: number;
  createdAt: number;
}

export interface PhotoStore {
  /** A photo just received, attached to nothing, with an id drawn by the server. */
  create(input: { width: number; height: number; bytes: number }): StoredPhoto;
  get(id: string): StoredPhoto | undefined;
  /**
   * Gives a photo attached to nothing to `messageId`; `false` when the photo is unknown or already
   * taken. An unknown message breaks the foreign key: that throws.
   */
  attach(id: string, messageId: string): boolean;
  /** The photos attached to nothing, the oldest first, with their age by the store's clock. */
  listUnattached(): { id: string; ageMs: number }[];
  /** Removes a photo still attached to nothing; `false` when unknown or taken since. */
  removeIfUnattached(id: string): boolean;
  remove(id: string): boolean;
  /** The ids of every photo. */
  ids(): string[];
  /** The ids of the photos of a conversation's messages. */
  idsInConversation(conversationId: string): string[];
}

export function createPhotoStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
): PhotoStore {
  return {
    create(input) {
      return db
        .insert(photos)
        .values({ id: newId(), messageId: null, ...input, createdAt: now() })
        .returning()
        .get();
    },
    get(id) {
      return db.select().from(photos).where(eq(photos.id, id)).get();
    },
    attach(id, messageId) {
      const result = db
        .update(photos)
        .set({ messageId })
        .where(and(eq(photos.id, id), isNull(photos.messageId)))
        .run();
      return result.changes > 0;
    },
    listUnattached() {
      const timestamp = now();
      return db
        .select({ id: photos.id, createdAt: photos.createdAt })
        .from(photos)
        .where(isNull(photos.messageId))
        .orderBy(asc(photos.createdAt), asc(photos.id))
        .all()
        .map(({ id, createdAt }) => ({ id, ageMs: timestamp - createdAt }));
    },
    removeIfUnattached(id) {
      const result = db
        .delete(photos)
        .where(and(eq(photos.id, id), isNull(photos.messageId)))
        .run();
      return result.changes > 0;
    },
    remove(id) {
      return db.delete(photos).where(eq(photos.id, id)).run().changes > 0;
    },
    ids() {
      return db
        .select({ id: photos.id })
        .from(photos)
        .all()
        .map(({ id }) => id);
    },
    idsInConversation(conversationId) {
      return db
        .select({ id: photos.id })
        .from(photos)
        .innerJoin(messages, eq(messages.id, photos.messageId))
        .where(eq(messages.conversationId, conversationId))
        .all()
        .map(({ id }) => id);
    },
  };
}
