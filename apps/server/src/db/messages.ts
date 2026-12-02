import {
  messageActivitySchema,
  type ActivityEntry,
  type Message,
  type MessageActivity,
  type MessageRole,
  type MessageStatus,
} from '@murphy/shared';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { conversations, messages } from './schema';

export interface MessageStore {
  append(input: {
    conversationId: string;
    role: MessageRole;
    content: string;
    status: MessageStatus;
  }): Message;
  /** With `activity`, saves it too (an empty list removes it); without, keeps the saved one. */
  update(
    id: string,
    patch: { content: string; status: MessageStatus; activity?: readonly ActivityEntry[] },
  ): Message | undefined;
  /**
   * Saves the tool activity of a reply while it is generated, an empty list removing it. Progress
   * only: the conversation does not move in the list. Changes nothing for an unknown message.
   */
  setActivity(id: string, activity: readonly ActivityEntry[]): void;
  /**
   * Turns every `running` bubble into `cancelled`. Only at startup, when no reply can be running:
   * a bubble still running then was left by a server stopped hard during a tool.
   */
  cancelRunningActivity(): void;
  list(conversationId: string): Message[];
  /** The texts of the owner's messages of the conversation, in order: nothing else is read. */
  userContents(conversationId: string): string[];
  last(conversationId: string): Message | undefined;
}

type Row = typeof messages.$inferSelect;

function toMessage(row: Row): Message {
  const activity = readActivity(row.activity);
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    content: row.content,
    status: row.status,
    createdAt: new Date(row.createdAt).toISOString(),
    ...(activity === undefined ? {} : { activity }),
  };
}

/**
 * The saved activity, when it is a valid non-empty list. Anything else reads as no activity: a
 * damaged column must never keep the conversation from being read.
 */
function readActivity(value: string | null): MessageActivity | undefined {
  if (value === null) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    return undefined;
  }
  const parsed = messageActivitySchema.safeParse(json);
  return parsed.success && parsed.data.length > 0 ? parsed.data : undefined;
}

const RUNNING = '"state":"running"';
const CANCELLED = '"state":"cancelled"';

/** What the column holds: null for a message without any tool call. */
function writeActivity(activity: readonly ActivityEntry[]): string | null {
  return activity.length === 0 ? null : JSON.stringify(activity);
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
        const row = tx
          .insert(messages)
          .values({
            id: newId(),
            conversationId: input.conversationId,
            role: input.role,
            content: input.content,
            status: input.status,
            createdAt: timestamp,
            seq: sql`(SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE conversation_id = ${input.conversationId})`,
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
        const [row] = tx
          .update(messages)
          .set({
            content: patch.content,
            status: patch.status,
            ...(patch.activity === undefined ? {} : { activity: writeActivity(patch.activity) }),
          })
          .where(eq(messages.id, id))
          .returning()
          .all();
        if (!row) return undefined;
        tx.update(conversations)
          .set({ updatedAt: now() })
          .where(eq(conversations.id, row.conversationId))
          .run();
        return toMessage(row);
      });
    },
    setActivity(id, activity) {
      db.update(messages)
        .set({ activity: writeActivity(activity) })
        .where(eq(messages.id, id))
        .run();
    },
    cancelRunningActivity() {
      // The column is JSON.stringify output: a quote inside a label is escaped, so this exact text
      // only ever matches a state. Entries with any other state are left as they are.
      db.update(messages)
        .set({ activity: sql`replace(${messages.activity}, ${RUNNING}, ${CANCELLED})` })
        .where(sql`instr(${messages.activity}, ${RUNNING}) > 0`)
        .run();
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
    userContents(conversationId) {
      return db
        .select({ content: messages.content })
        .from(messages)
        .where(and(eq(messages.conversationId, conversationId), eq(messages.role, 'user')))
        .orderBy(asc(messages.seq))
        .all()
        .map((row) => row.content);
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
