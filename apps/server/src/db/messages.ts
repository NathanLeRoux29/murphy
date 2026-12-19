import {
  isWebSource,
  MAX_TOOL_CALLS_PER_REPLY,
  messageActivitySchema,
  sourceListSchema,
  type ActivityEntry,
  type Message,
  type MessageActivity,
  type MessageRole,
  type MessageStatus,
  type ReplySource,
  type Source,
} from '@murphy/shared';
import { and, asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { ActionStore } from './actions';
import type { DrizzleDb } from './client';
import type { DocumentStore } from './documents';
import { readJson } from './json';
import type { MemoryStore } from './memory';
import type { PhotoStore } from './photos';
import { searchMessages, type MessageMatch, type SearchOptions } from './messageSearch';
import { conversations, messages } from './schema';

export interface MessageStore {
  append(input: {
    conversationId: string;
    role: MessageRole;
    content: string;
    status: MessageStatus;
    /** For a reply to a turn the app launched: the instruction of the server it answers. */
    prompt?: string;
  }): Message;
  /**
   * With `activity` or `sources`, saves them too (an empty list removes them); without, keeps the
   * saved ones.
   */
  update(
    id: string,
    patch: {
      content: string;
      status: MessageStatus;
      activity?: readonly ActivityEntry[];
      sources?: readonly ReplySource[];
    },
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
  /**
   * The messages of a conversation, in order, each reply with what it did to the memory and the
   * action it proposed, each message of the owner with its photos and documents.
   */
  list(conversationId: string): Message[];
  /** The texts of the owner's messages of the conversation, in order: nothing else is read. */
  userContents(conversationId: string): string[];
  /**
   * The instructions of the server the replies of a conversation answer, by reply id: only the
   * model reads them (`selectHistory`), never the app.
   */
  prompts(conversationId: string): Map<string, string>;
  last(conversationId: string): Message | undefined;
  /**
   * Every web page the replies of a conversation cite, reply by reply in the conversation's order,
   * each as its reply numbers it: the pages the owner may ask Murphy to open again.
   */
  listSources(conversationId: string): Source[];
  /**
   * The messages of the other conversations that match the words of `text` (`searchMessages`):
   * what `search_conversations` gives the model. A failure of SQLite throws.
   */
  search(text: string, options: SearchOptions): MessageMatch[];
}

type Row = typeof messages.$inferSelect;

function toMessage(row: Row): Message {
  const activity = readActivity(row.activity);
  const sources = readSources(row.sources);
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    content: row.content,
    status: row.status,
    createdAt: new Date(row.createdAt).toISOString(),
    ...(activity === undefined ? {} : { activity }),
    ...(sources === undefined ? {} : { sources }),
  };
}

/**
 * The saved activity, when it is a valid non-empty list. Anything else reads as no activity: a
 * damaged column must never keep the conversation from being read. A longer list than the cap,
 * saved by a server older than it, reads as its first steps.
 */
function readActivity(value: string | null): MessageActivity | undefined {
  if (value === null) return undefined;
  const saved = readJson(value);
  const steps = Array.isArray(saved) ? saved.slice(0, MAX_TOOL_CALLS_PER_REPLY) : saved;
  const parsed = messageActivitySchema.safeParse(steps);
  return parsed.success && parsed.data.length > 0 ? parsed.data : undefined;
}

/** The saved sources, read like the activity: anything but a valid non-empty list is none. */
function readSources(value: string | null): ReplySource[] | undefined {
  if (value === null) return undefined;
  const parsed = sourceListSchema.safeParse(readJson(value));
  return parsed.success && parsed.data.length > 0 ? parsed.data : undefined;
}

const RUNNING = '"state":"running"';
const CANCELLED = '"state":"cancelled"';

/** What a list column holds: null for no entry, never an empty list. */
function writeList(list: readonly unknown[]): string | null {
  return list.length === 0 ? null : JSON.stringify(list);
}

export function createMessageStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  {
    memory,
    actions,
    photos,
    documents,
  }: {
    memory: Pick<MemoryStore, 'eventsByMessage'>;
    actions: Pick<ActionStore, 'byMessage'>;
    photos: Pick<PhotoStore, 'byConversation'>;
    documents: Pick<DocumentStore, 'byConversation'>;
  },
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
            prompt: input.prompt ?? null,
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
            ...(patch.activity === undefined ? {} : { activity: writeList(patch.activity) }),
            ...(patch.sources === undefined ? {} : { sources: writeList(patch.sources) }),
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
        .set({ activity: writeList(activity) })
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
      const events = memory.eventsByMessage(conversationId);
      const proposed = actions.byMessage(conversationId);
      const sent = photos.byConversation(conversationId);
      const sentDocuments = documents.byConversation(conversationId);
      return db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conversationId))
        .orderBy(asc(messages.seq))
        .all()
        .map((row) => {
          const message = toMessage(row);
          if (row.role === 'user') {
            const messagePhotos = sent.get(row.id);
            const messageDocuments = sentDocuments.get(row.id);
            return {
              ...message,
              ...(messagePhotos === undefined ? {} : { photos: messagePhotos }),
              ...(messageDocuments === undefined ? {} : { documents: messageDocuments }),
            };
          }
          const memoryEvents = events.get(row.id);
          const replyActions = proposed.get(row.id);
          return {
            ...message,
            ...(memoryEvents === undefined ? {} : { memory: memoryEvents }),
            ...(replyActions === undefined ? {} : { actions: replyActions }),
          };
        });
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
    prompts(conversationId) {
      const rows = db
        .select({ id: messages.id, prompt: messages.prompt })
        .from(messages)
        .where(and(eq(messages.conversationId, conversationId), isNotNull(messages.prompt)))
        .all();
      return new Map(rows.flatMap(({ id, prompt }) => (prompt === null ? [] : [[id, prompt]])));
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
    listSources(conversationId) {
      return db
        .select({ sources: messages.sources })
        .from(messages)
        .where(and(eq(messages.conversationId, conversationId), isNotNull(messages.sources)))
        .orderBy(asc(messages.seq))
        .all()
        .flatMap((row) => (readSources(row.sources) ?? []).filter(isWebSource));
    },
    search(text, options) {
      return searchMessages(db, text, options);
    },
  };
}
