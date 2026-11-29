import type { Message, MessageRole, MessageStatus } from '@murphy/shared';
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { conversations, messages } from './schema';

export interface MessageStore {
  append(input: {
    conversationId: string;
    role: MessageRole;
    content: string;
    status: MessageStatus;
  }): Message;
  update(id: string, patch: { content: string; status: MessageStatus }): Message | undefined;
  list(conversationId: string): Message[];
  last(conversationId: string): Message | undefined;
}

type Row = typeof messages.$inferSelect;

function toMessage(row: Row): Message {
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    content: row.content,
    status: row.status,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export function createMessageStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
): MessageStore {
  return {
    append(input) {
      // better-sqlite3 transactions are synchronous: seq is computed and used atomically.
      return db.transaction((tx) => {
        const timestamp = now();
        const next = tx
          .select({ value: sql<number>`coalesce(max(${messages.seq}), 0) + 1` })
          .from(messages)
          .where(eq(messages.conversationId, input.conversationId))
          .get();
        const row = tx
          .insert(messages)
          .values({
            id: newId(),
            conversationId: input.conversationId,
            role: input.role,
            content: input.content,
            status: input.status,
            createdAt: timestamp,
            seq: next?.value ?? 1,
          })
          .returning()
          .get();
        tx.update(conversations)
          .set({ updatedAt: timestamp })
          .where(eq(conversations.id, input.conversationId))
          .run();
        return toMessage(row);
      });
    },
    update(id, patch) {
      return db.transaction((tx) => {
        // Drizzle types `.get()` as non-undefined, but it is undefined when no row matches.
        const row = tx
          .update(messages)
          .set({ content: patch.content, status: patch.status })
          .where(eq(messages.id, id))
          .returning()
          .get() as Row | undefined;
        if (!row) return undefined;
        tx.update(conversations)
          .set({ updatedAt: now() })
          .where(eq(conversations.id, row.conversationId))
          .run();
        return toMessage(row);
      });
    },
    list(conversationId) {
      return db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conversationId))
        .orderBy(asc(messages.seq))
        .all()
        .map(toMessage);
    },
    last(conversationId) {
      const row = db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conversationId))
        .orderBy(desc(messages.seq))
        .limit(1)
        .get();
      return row ? toMessage(row) : undefined;
    },
  };
}
