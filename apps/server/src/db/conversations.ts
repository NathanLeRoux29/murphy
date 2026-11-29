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

export function createConversationStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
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
        .orderBy(desc(conversations.updatedAt))
        .all()
        .map(toConversation);
    },
    get(id) {
      const row = db.select().from(conversations).where(eq(conversations.id, id)).get();
      return row ? toConversation(row) : undefined;
    },
    rename(id, title) {
      // Drizzle types `.get()` as non-undefined, but it is undefined when no row matches.
      const row = db
        .update(conversations)
        .set({ title, updatedAt: now() })
        .where(eq(conversations.id, id))
        .returning()
        .get() as Row | undefined;
      return row ? toConversation(row) : undefined;
    },
    setTitleIfEmpty(id, title) {
      const result = db
        .update(conversations)
        .set({ title, updatedAt: now() })
        .where(and(eq(conversations.id, id), isNull(conversations.title)))
        .run();
      return result.changes > 0;
    },
    remove(id) {
      return db.delete(conversations).where(eq(conversations.id, id)).run().changes > 0;
    },
  };
}
