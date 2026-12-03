import type { MessageRole } from '@murphy/shared';
import { sql } from 'drizzle-orm';
import type { DrizzleDb } from './client';

/** The most words of a search the query keeps: enough for a few keywords, never a long text. */
export const MAX_SEARCH_WORDS = 12;

/** From how many letters or digits a word also matches the longer words it starts (plurals…). */
const PREFIX_FROM = 3;

/**
 * How many tokens (words, more or less) the excerpt of a message keeps around the passage found:
 * a few sentences. 64 is the most FTS5's `snippet` gives.
 */
const EXCERPT_TOKENS = 64;

/** A letter or a digit: a word without any gives FTS5 no token, and would match nothing. */
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/gu;

/** What separates the tokens of a word for FTS5's `unicode61`: anything but letters and digits. */
const TOKEN_SEPARATOR = /[^\p{L}\p{N}]+/u;

/**
 * Common French words, folded (lower case, no accents): too frequent to be keywords. Only the
 * « any » mode leaves them out, where one of them alone would bring back unrelated messages.
 */
const COMMON_WORDS: ReadonlySet<string> = new Set([
  'aux',
  'avec',
  'aussi',
  'avait',
  'avoir',
  'car',
  'ces',
  'cette',
  'comme',
  'dans',
  'des',
  'donc',
  'elle',
  'elles',
  'est',
  'etait',
  'ete',
  'etre',
  'eux',
  'fait',
  'ils',
  'les',
  'leur',
  'leurs',
  'lui',
  'mais',
  'mes',
  'moi',
  'mon',
  'meme',
  'nos',
  'notre',
  'nous',
  'ont',
  'par',
  'pas',
  'peu',
  'plus',
  'pour',
  'quand',
  'que',
  'quel',
  'quelle',
  'qui',
  'quoi',
  'sans',
  'ses',
  'son',
  'sont',
  'sous',
  'sur',
  'tes',
  'toi',
  'ton',
  'tous',
  'tout',
  'toute',
  'tres',
  'une',
  'vos',
  'votre',
  'vous',
]);

/** A token as the index compares it: lower case, accents removed (`remove_diacritics`). */
function folded(token: string): string {
  return token.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** A quoted string of FTS5, its quotes doubled; a prefix from `PREFIX_FROM` letters on. */
function phrase(text: string, letters: number): string {
  const quoted = `"${text.replaceAll('"', '""')}"`;
  return letters >= PREFIX_FROM ? `${quoted}*` : quoted;
}

/**
 * The FTS5 query of a search, built here word by word: never the model's text as is. Each word is
 * a quoted string, its quotes doubled, so that no operator (`OR`, `NEAR`, `-`, `^`, `*`, `col:`,
 * parentheses) of the model is read as one; FTS5 splits it into tokens as it splits the messages.
 * A word of `PREFIX_FROM` letters or more also matches the words it starts.
 *
 * `all`: every word is required, as written. `any`: one keyword is enough. The words are cut into
 * tokens as FTS5 cuts them (« d'un » is « d » and « un »), and only the tokens of `PREFIX_FROM`
 * letters or more that are not common words (`COMMON_WORDS`) are kept: one of those alone would
 * bring back half the messages. `undefined` when no word, or no keyword, is left.
 */
export function ftsQuery(text: string, mode: 'all' | 'any'): string | undefined {
  const words = text
    .split(/\s+/u)
    .flatMap((word) => {
      const letters = word.match(LETTER_OR_DIGIT);
      return letters === null ? [] : [{ word, letters: letters.length }];
    })
    .slice(0, MAX_SEARCH_WORDS);
  if (mode === 'all') {
    if (words.length === 0) return undefined;
    return words.map(({ word, letters }) => phrase(word, letters)).join(' ');
  }
  const keywords = words
    .flatMap(({ word }) => word.split(TOKEN_SEPARATOR))
    .filter((token) => Array.from(token).length >= PREFIX_FROM && !COMMON_WORDS.has(folded(token)));
  if (keywords.length === 0) return undefined;
  return keywords.map((token) => phrase(token, PREFIX_FROM)).join(' OR ');
}

/** A message found by a search, with the conversation it belongs to. */
export interface MessageMatch {
  messageId: string;
  conversationId: string;
  /** The conversation's title as it is now, `null` when it has none. */
  conversationTitle: string | null;
  role: MessageRole;
  /** When the message was written. */
  createdAt: string;
  /** A few sentences of the message around the passage found, `…` where it is cut. */
  excerpt: string;
}

export interface SearchOptions {
  /** The conversation in progress: already in the model's context. */
  excludeConversationId: string;
  limit: number;
}

interface Row {
  messageId: string;
  conversationId: string;
  conversationTitle: string | null;
  role: MessageRole;
  createdAt: number;
  excerpt: string;
}

function run(db: DrizzleDb, query: string, { excludeConversationId, limit }: SearchOptions): Row[] {
  return db.all<Row>(sql`
    SELECT m.id AS messageId, m.conversation_id AS conversationId, c.title AS conversationTitle,
      m.role AS role, m.created_at AS createdAt,
      snippet(messages_fts, 0, '', '', '…', ${EXCERPT_TOKENS}) AS excerpt
    FROM messages_fts
    JOIN messages m ON m.id = messages_fts.message_id
    JOIN conversations c ON c.id = m.conversation_id
    WHERE messages_fts MATCH ${query} AND messages_fts.conversation_id <> ${excludeConversationId}
    ORDER BY bm25(messages_fts)
    LIMIT ${limit}
  `);
}

/**
 * The messages of the other conversations that match the words of `text`, the most relevant
 * first (bm25), `limit` at most: those holding every word, or, when none does, those holding any
 * word that is not a short one.
 * Nothing for a text without any word to look for. A failure of SQLite throws.
 */
export function searchMessages(
  db: DrizzleDb,
  text: string,
  options: SearchOptions,
): MessageMatch[] {
  const all = ftsQuery(text, 'all');
  if (all === undefined) return [];
  let rows = run(db, all, options);
  if (rows.length === 0) {
    const any = ftsQuery(text, 'any');
    if (any !== undefined && any !== all) rows = run(db, any, options);
  }
  return rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString() }));
}
