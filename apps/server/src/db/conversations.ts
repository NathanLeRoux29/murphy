import type { Conversation } from '@murphy/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { conversations } from './schema';

export interface ConversationStore {
  create(): Conversation;
  list(): Conversation[];
  get(id: string): Conversation | undefined;
  rename(id: string, title: string): Conversation | undefined;
  setTitleIfEmpty(id: string, title: string): boolean;
  remove(id: string): boolean;
}

type Row = typeof conversations.$inferSelect;

function toConversation(row: Row): Conversation {
  return {
    id: row.id,
    title: row.title,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

/**
 * `afterErase` runs once a conversation is deleted, outside any transaction: it takes its messages
 * out of the write-ahead log too.
 */
export function createConversationStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): ConversationStore {
  return {
    create() {
      const timestamp = now();
      const row = db
        .insert(conversations)
        .values({ id: newId(), title: null, createdAt: timestamp, updatedAt: timestamp })
        .returning()
        .get();
      return toConversation(row);
    },
    list() {
      return db
        .select()
        .from(conversations)
        .orderBy(
          desc(conversations.updatedAt),
          desc(conversations.createdAt),
          desc(conversations.id),
        )
        .all()
        .map(toConversation);
    },
    get(id) {
      const row = db.select().from(conversations).where(eq(conversations.id, id)).get();
      return row ? toConversation(row) : undefined;
    },
    rename(id, title) {
      const [row] = db
        .update(conversations)
        .set({ title, updatedAt: now() })
        .where(eq(conversations.id, id))
        .returning()
        .all();
      return row ? toConversation(row) : undefined;
    },
    setTitleIfEmpty(id, title) {
      const result = db
        .update(conversations)
        .set({ title })
        .where(and(eq(conversations.id, id), isNull(conversations.title)))
        .run();
      return result.changes > 0;
    },
    remove(id) {
      const removed = db.delete(conversations).where(eq(conversations.id, id)).run().changes > 0;
      if (removed) afterErase();
      return removed;
    },
  };
}
