import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    title: text('title'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('conversations_updated_at_idx').on(table.updatedAt)],
);

/**
 * The messages of the conversations. The index of the search in the earlier conversations, the
 * FTS5 table `messages_fts`, its map `messages_fts_map` and the triggers that keep them in step,
 * live in the SQL migration `drizzle/0004_messages_search.sql`, out of this schema: they read
 * `messages.content`, `id`, `conversation_id` and `created_at`, and a change to these columns
 * must change them too.
 */
export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    content: text('content').notNull(),
    status: text('status', { enum: ['complete', 'interrupted', 'error'] }).notNull(),
    createdAt: integer('created_at').notNull(),
    seq: integer('seq').notNull(),
    /** JSON list of the tool bubbles of a reply, in order; null for a message without any tool call. */
    activity: text('activity'),
    /**
     * JSON list of the sources a reply cites, numbered as its text shows them; null for a message
     * that cites none.
     */
    sources: text('sources'),
  },
  (table) => [
    unique('messages_conversation_id_seq_unique').on(table.conversationId, table.seq),
    check('messages_role_check', sql`${table.role} IN ('user', 'assistant')`),
    check('messages_status_check', sql`${table.status} IN ('complete', 'interrupted', 'error')`),
  ],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
