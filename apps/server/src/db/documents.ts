import type { DocumentFile, DocumentKind } from '@murphy/shared';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { ftsQuery } from './messageSearch';
import { documentPageImages, documentParts, documents, messages } from './schema';

/** A document as stored: its file is named by its id, in the documents folder. */
export interface StoredDocument {
  id: string;
  /** The message that took it; `null` until then. */
  messageId: string | null;
  name: string;
  kind: DocumentKind;
  mediaType: string;
  bytes: number;
  pages: number | null;
  sheets: number | null;
  createdAt: number;
  /** Its place among the attachments of its message, from 0; `null` until attached. */
  position: number | null;
}

/** A part of a document's text: a page, a sheet (with its name), or the whole text. */
interface DocumentPart {
  position: number;
  title: string | null;
  text: string;
}

/**
 * A page of a scanned PDF rendered as a JPEG picture: its file is `<document id>.<position>.jpg`
 * in the documents folder.
 */
interface DocumentPageImage {
  /** The page, from 1. */
  position: number;
  width: number;
  height: number;
  /** The size of its JPEG. */
  bytes: number;
}

/** A document just read, with its text, before it has an id. */
export interface NewDocument {
  name: string;
  kind: DocumentKind;
  mediaType: string;
  bytes: number;
  pages?: number;
  sheets?: number;
  parts: readonly { position: number; title?: string | undefined; text: string }[];
  /** A scanned PDF's first pages, rendered as pictures. */
  pageImages?: readonly DocumentPageImage[];
}

/** A passage found by a search, with the document and the part it lies in. */
interface DocumentMatch {
  documentId: string;
  name: string;
  position: number;
  title: string | null;
  /** A few sentences around the passage found, `…` where it is cut. */
  excerpt: string;
}

export interface DocumentStore {
  /** A document just received, attached to nothing, with its parts and an id drawn by the server. */
  create(input: NewDocument): StoredDocument;
  get(id: string): StoredDocument | undefined;
  /** The parts of a document, in their order; none for an unknown one. */
  parts(id: string): DocumentPart[];
  /**
   * The pages of a scanned PDF rendered as pictures, in their order (among the first ones only,
   * a page without a picture left out: `pages` counts them all); none for any other document, or
   * an unknown one.
   */
  pageImages(id: string): DocumentPageImage[];
  /**
   * Gives a document attached to nothing to `messageId`, at `position` among its attachments
   * (from 0); `false` when unknown or already taken. An unknown message breaks the foreign key.
   */
  attach(id: string, messageId: string, position: number): boolean;
  /** The documents attached to nothing, the oldest first, with their age by the store's clock. */
  listUnattached(): { id: string; ageMs: number }[];
  /** Removes a document still attached to nothing, its text with it; `false` when unknown or taken. */
  removeIfUnattached(id: string): boolean;
  /** Removes a document, its text with it. */
  remove(id: string): boolean;
  /** The ids of every document. */
  ids(): string[];
  /** The ids of the documents of a conversation's messages. */
  idsInConversation(conversationId: string): string[];
  /**
   * The documents of each message of a conversation that has any, in the order they were sent,
   * as the app reads them (`documentSchema`).
   */
  byConversation(conversationId: string): Map<string, DocumentFile[]>;
  /**
   * The passages of the documents of a conversation that hold the words of `text`, the most
   * relevant first, `limit` at most: those holding every word, or, when none does, any keyword
   * (`ftsQuery`). Nothing for a text without any word to look for. With `documentId`, in that
   * document only, when it belongs to the conversation.
   */
  search(conversationId: string, text: string, limit: number, documentId?: string): DocumentMatch[];
}

/** How many tokens the excerpt of a passage keeps: a few sentences, the most FTS5 gives. */
const EXCERPT_TOKENS = 64;

/**
 * `afterErase` runs once text has left the base (a document removed, attached or not): its
 * deleted pages are then pushed out of the journal.
 */
export function createDocumentStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): DocumentStore {
  function run(
    conversationId: string,
    query: string,
    limit: number,
    documentId: string | undefined,
  ): DocumentMatch[] {
    const inDocument = documentId === undefined ? sql`` : sql` AND d.id = ${documentId}`;
    return db.all<DocumentMatch>(sql`
      SELECT d.id AS documentId, d.name AS name, p.position AS position, p.title AS title,
        snippet(document_parts_fts, -1, '', '', '…', ${EXCERPT_TOKENS}) AS excerpt
      FROM document_parts_fts
      JOIN document_parts p ON p.id = document_parts_fts.rowid
      JOIN documents d ON d.id = p.document_id
      JOIN messages m ON m.id = d.message_id
      WHERE document_parts_fts MATCH ${query} AND m.conversation_id = ${conversationId}${inDocument}
      ORDER BY bm25(document_parts_fts)
      LIMIT ${limit}
    `);
  }

  return {
    create({ parts, pageImages = [], pages, sheets, ...input }) {
      return db.transaction((tx) => {
        const document = tx
          .insert(documents)
          .values({
            id: newId(),
            messageId: null,
            ...input,
            pages: pages ?? null,
            sheets: sheets ?? null,
            createdAt: now(),
          })
          .returning()
          .get();
        for (const { position, title, text } of parts) {
          tx.insert(documentParts)
            .values({ documentId: document.id, position, title: title ?? null, text })
            .run();
        }
        for (const image of pageImages) {
          tx.insert(documentPageImages)
            .values({ documentId: document.id, ...image })
            .run();
        }
        return document;
      });
    },
    get(id) {
      return db.select().from(documents).where(eq(documents.id, id)).get();
    },
    parts(id) {
      return db
        .select({
          position: documentParts.position,
          title: documentParts.title,
          text: documentParts.text,
        })
        .from(documentParts)
        .where(eq(documentParts.documentId, id))
        .orderBy(asc(documentParts.position))
        .all();
    },
    pageImages(id) {
      return db
        .select({
          position: documentPageImages.position,
          width: documentPageImages.width,
          height: documentPageImages.height,
          bytes: documentPageImages.bytes,
        })
        .from(documentPageImages)
        .where(eq(documentPageImages.documentId, id))
        .orderBy(asc(documentPageImages.position))
        .all();
    },
    attach(id, messageId, position) {
      const result = db
        .update(documents)
        .set({ messageId, position })
        .where(and(eq(documents.id, id), isNull(documents.messageId)))
        .run();
      return result.changes > 0;
    },
    listUnattached() {
      const timestamp = now();
      return db
        .select({ id: documents.id, createdAt: documents.createdAt })
        .from(documents)
        .where(isNull(documents.messageId))
        .orderBy(asc(documents.createdAt), asc(documents.id))
        .all()
        .map(({ id, createdAt }) => ({ id, ageMs: timestamp - createdAt }));
    },
    removeIfUnattached(id) {
      const removed =
        db
          .delete(documents)
          .where(and(eq(documents.id, id), isNull(documents.messageId)))
          .run().changes > 0;
      if (removed) afterErase();
      return removed;
    },
    remove(id) {
      const removed = db.delete(documents).where(eq(documents.id, id)).run().changes > 0;
      if (removed) afterErase();
      return removed;
    },
    ids() {
      return db
        .select({ id: documents.id })
        .from(documents)
        .all()
        .map(({ id }) => id);
    },
    idsInConversation(conversationId) {
      return db
        .select({ id: documents.id })
        .from(documents)
        .innerJoin(messages, eq(messages.id, documents.messageId))
        .where(eq(messages.conversationId, conversationId))
        .all()
        .map(({ id }) => id);
    },
    byConversation(conversationId) {
      const rows = db
        .select({
          messageId: documents.messageId,
          id: documents.id,
          name: documents.name,
          kind: documents.kind,
          bytes: documents.bytes,
          pages: documents.pages,
          sheets: documents.sheets,
        })
        .from(documents)
        .innerJoin(messages, eq(messages.id, documents.messageId))
        .where(eq(messages.conversationId, conversationId))
        .orderBy(asc(messages.seq), asc(documents.position), asc(documents.id))
        .all();
      const byMessage = new Map<string, DocumentFile[]>();
      for (const { messageId, pages, sheets, ...document } of rows) {
        // Never null after the join on the message.
        if (messageId === null) continue;
        const list = byMessage.get(messageId) ?? [];
        list.push({
          ...document,
          ...(pages === null ? {} : { pages }),
          ...(sheets === null ? {} : { sheets }),
        });
        byMessage.set(messageId, list);
      }
      return byMessage;
    },
    search(conversationId, text, limit, documentId) {
      const all = ftsQuery(text, 'all');
      if (all === undefined) return [];
      const rows = run(conversationId, all, limit, documentId);
      if (rows.length > 0) return rows;
      const any = ftsQuery(text, 'any');
      return any === undefined || any === all ? rows : run(conversationId, any, limit, documentId);
    },
  };
}
