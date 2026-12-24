import {
  MAX_MEMORY_FACT_LENGTH,
  MAX_MEMORY_FACTS,
  memoryEventSchema,
  memoryFactTextSchema,
  type MemoryEvent,
  type MemoryFact,
  type MemoryOrigin,
} from '@murphy/shared';
import { and, asc, count, desc, eq, or, sql } from 'drizzle-orm';
import { findSecret } from '../memory/secrets';
import type { DrizzleDb } from './client';
import { conversations, memoryEvents, memoryFacts, messages } from './schema';

/**
 * Why the memory refused a write: a text it does not take (`invalid`, `secret`), a full card, a
 * fact, a reply of Murphy (`message`) or an event it does not hold, or an undo it can no longer do
 * (the fact `changed` since, or the event is already `undone`).
 */
export type MemoryRefusal =
  | 'invalid'
  | 'secret'
  | 'full'
  | 'fact_not_found'
  | 'message_not_found'
  | 'event_not_found'
  | 'changed'
  | 'undone';

/** A write the memory refused, nothing written: its message is French, for the owner. */
export class MemoryError extends Error {
  constructor(
    readonly reason: MemoryRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'MemoryError';
  }
}

/** The origins of a fact Murphy saves: `manual` belongs to the owner. */
type MurphyOrigin = Exclude<MemoryOrigin, 'manual'>;

/** A fact written by Murphy during a reply, and the event the line under the reply shows. */
interface MemoryWrite {
  fact: MemoryFact;
  event: MemoryEvent;
}

export interface MemoryStore {
  /** The card, the most recently learned fact first. */
  list(): MemoryFact[];
  get(id: string): MemoryFact | undefined;
  count(): number;
  /** A fact added by hand (`manual`); refused once the card is full. */
  add(text: string): MemoryFact;
  /**
   * A fact corrected by the owner: a fact Murphy said or inferred becomes `said`, a fact added by
   * hand stays `manual`.
   */
  correct(id: string, text: string): MemoryFact;
  /**
   * Removes a fact, and every event that names it (the memory lines that would still show its
   * text): `false` when there was none.
   */
  remove(id: string): boolean;
  /** Empties the card and every event; the conversations stay. */
  clear(): void;
  /**
   * The fact of the card that says the same as `text` (`sameText`): Murphy gives its ref back
   * instead of saving a second copy (#527). `undefined` when none does.
   */
  same(text: string): MemoryFact | undefined;
  /** Murphy saves a fact learned in the conversation of the reply `messageId`. */
  remember(input: { messageId: string; text: string; origin: MurphyOrigin }): MemoryWrite;
  /** Murphy rewrites a fact, with the origin given: never the fact's old one by default. */
  update(input: {
    messageId: string;
    factId: string;
    text: string;
    origin: MemoryOrigin;
  }): MemoryWrite;
  /** Murphy forgets a fact. */
  forget(input: { messageId: string; factId: string }): { event: MemoryEvent };
  /**
   * Murphy forgets `factId` to make room for a new fact, in one transaction: nothing is forgotten
   * if the new fact is refused. The events: the fact forgotten (`make_room`, `replacedBy`), then
   * the new one saved.
   */
  replace(input: { messageId: string; factId: string; text: string; origin: MurphyOrigin }): {
    fact: MemoryFact;
    events: [MemoryEvent, MemoryEvent];
  };
  /**
   * Undoes an event, only if no fact it touches changed since. Either event of a replacement
   * undoes it by an exchange: the old fact comes back, the new one goes. Returns the events undone:
   * the event, then for a replacement the other one, taken back with it.
   */
  undo(eventId: string): MemoryEvent[];
  /** The events of the replies of a conversation, by message, each list in order. */
  eventsByMessage(conversationId: string): Map<string, MemoryEvent[]>;
}

type FactRow = typeof memoryFacts.$inferSelect;
type EventRow = typeof memoryEvents.$inferSelect;
type FactWithTitle = FactRow & { conversationTitle: string | null };

/** Why a fact's text is refused, besides a secret: for the owner. */
export const INVALID_FACT_TEXT = `Le fait doit tenir sur une ligne, entre 1 et ${String(MAX_MEMORY_FACT_LENGTH)} caractères.`;

/** No fact of that identifier: for the owner. */
export const FACT_NOT_FOUND = 'Fait introuvable.';

const MESSAGES = {
  invalid: INVALID_FACT_TEXT,
  secret:
    "Ce fait ressemble à un mot de passe, un code, un numéro de carte ou une clé : il n'est pas enregistré.",
  full: "Ta fiche est pleine. Pour ajouter un fait à la main, supprime d'abord un fait.",
  fullMurphy: 'Ta fiche est pleine.',
  fullUndo: "Ta fiche est pleine : supprime d'abord un fait pour remettre celui-ci.",
  eventNotFound: 'Événement introuvable.',
  messageNotFound: 'Message introuvable.',
  changed: "Ce fait a changé depuis : l'annulation n'est plus possible.",
  undone: 'Déjà annulé.',
} as const;

/** The text of a fact, trimmed, once checked: format, length, then the filter of secrets. */
function checkedText(text: string): string {
  const parsed = memoryFactTextSchema.safeParse(text);
  if (!parsed.success) throw new MemoryError('invalid', MESSAGES.invalid);
  if (findSecret(parsed.data) !== undefined) throw new MemoryError('secret', MESSAGES.secret);
  return parsed.data;
}

/**
 * A fact's text as two facts are compared (#527): without accents, case, apostrophes of another
 * kind, repeated spaces, nor the punctuation that ends it. « Habite à Brest » and « habite a
 * brest. » say the same.
 */
function sameText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?…;,]+$/u, '')
    .trim();
}

function toFact(row: FactWithTitle): MemoryFact {
  return {
    id: row.id,
    text: row.text,
    origin: row.origin,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    conversationId: row.conversationId,
    conversationTitle: row.conversationTitle,
  };
}

function toEvent(row: EventRow): MemoryEvent {
  const fields = { id: row.id, factId: row.factId, text: row.text, undone: row.undone };
  switch (row.kind) {
    case 'saved':
      return { kind: 'saved', ...fields };
    case 'updated':
      return { kind: 'updated', ...fields, previous: row.previous ?? '' };
    case 'forgotten':
      return {
        kind: 'forgotten',
        ...fields,
        ...(row.reason === null ? {} : { reason: row.reason }),
        ...(row.replacedBy === null ? {} : { replacedBy: row.replacedBy }),
      };
  }
}

const factColumns = {
  id: memoryFacts.id,
  text: memoryFacts.text,
  origin: memoryFacts.origin,
  conversationId: memoryFacts.conversationId,
  revision: memoryFacts.revision,
  createdAt: memoryFacts.createdAt,
  updatedAt: memoryFacts.updatedAt,
  conversationTitle: conversations.title,
};

/**
 * `afterErase` runs once a fact's text has left the card or has been rewritten (a fact removed or
 * corrected, the card cleared, a fact rewritten, forgotten, replaced or taken back by an undo),
 * outside any transaction: it takes the text out of the write-ahead log too, and tells what kept
 * copies of the card (the greeting batches) to let them go.
 */
export function createMemoryStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): MemoryStore {
  /** The facts with the title of their conversation, to be narrowed and ordered. */
  function selectFacts() {
    return db
      .select(factColumns)
      .from(memoryFacts)
      .leftJoin(conversations, eq(memoryFacts.conversationId, conversations.id));
  }

  function findRow(id: string): FactWithTitle | undefined {
    return selectFacts().where(eq(memoryFacts.id, id)).get();
  }

  function requireRow(id: string): FactWithTitle {
    const row = findRow(id);
    if (row === undefined) throw new MemoryError('fact_not_found', FACT_NOT_FOUND);
    return row;
  }

  function factCount(): number {
    return db.select({ total: count() }).from(memoryFacts).get()?.total ?? 0;
  }

  function insertFact(fact: {
    id?: string;
    text: string;
    origin: MemoryOrigin;
    conversationId: string | null;
    revision?: number;
    createdAt?: number;
  }): FactWithTitle {
    const timestamp = now();
    const id = fact.id ?? newId();
    db.insert(memoryFacts)
      .values({
        id,
        text: fact.text,
        origin: fact.origin,
        conversationId: fact.conversationId,
        revision: fact.revision ?? 1,
        createdAt: fact.createdAt ?? timestamp,
        updatedAt: timestamp,
      })
      .run();
    return requireRow(id);
  }

  function rewriteFact(row: FactRow, text: string, origin: MemoryOrigin): FactWithTitle {
    db.update(memoryFacts)
      .set({ text, origin, revision: row.revision + 1, updatedAt: now() })
      .where(eq(memoryFacts.id, row.id))
      .run();
    return requireRow(row.id);
  }

  function deleteFact(id: string): boolean {
    return db.delete(memoryFacts).where(eq(memoryFacts.id, id)).run().changes > 0;
  }

  /**
   * The conversation of a reply of Murphy, which the facts he saves during it are learned in. A
   * message of the owner is no reply: the memory line shows under replies only.
   */
  function conversationOf(messageId: string): string {
    const row = db
      .select({ conversationId: messages.conversationId })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.role, 'assistant')))
      .get();
    if (row === undefined) throw new MemoryError('message_not_found', MESSAGES.messageNotFound);
    return row.conversationId;
  }

  function insertEvent(
    event: Omit<typeof memoryEvents.$inferInsert, 'id' | 'seq' | 'createdAt' | 'undone'>,
  ): MemoryEvent {
    const row = db
      .insert(memoryEvents)
      .values({
        ...event,
        id: newId(),
        seq: sql`(SELECT COALESCE(MAX(seq), 0) + 1 FROM memory_events WHERE message_id = ${event.messageId})`,
        createdAt: now(),
      })
      .returning()
      .get();
    return toEvent(row);
  }

  /** The event of a fact just saved. */
  function savedEvent(messageId: string, row: FactRow): MemoryEvent {
    return insertEvent({
      messageId,
      kind: 'saved',
      factId: row.id,
      text: row.text,
      origin: row.origin,
      factRevision: row.revision,
    });
  }

  /**
   * The event of a fact just forgotten, deleted already: what it takes to put the fact back. With
   * `replacedBy`, forgotten to make room for that new fact.
   */
  function forgottenEvent(messageId: string, row: FactRow, replacedBy?: string): MemoryEvent {
    return insertEvent({
      messageId,
      kind: 'forgotten',
      factId: row.id,
      text: row.text,
      origin: row.origin,
      factRevision: row.revision,
      factCreatedAt: row.createdAt,
      factConversationId: row.conversationId,
      ...(replacedBy === undefined ? {} : { reason: 'make_room', replacedBy }),
    });
  }

  function markUndone(row: EventRow): MemoryEvent {
    db.update(memoryEvents).set({ undone: true }).where(eq(memoryEvents.id, row.id)).run();
    return toEvent({ ...row, undone: true });
  }

  /** The fact as the event left it, or a refusal when it changed (or went) since. */
  function unchangedSince(event: EventRow): FactRow {
    const row = findRow(event.factId);
    if (row?.revision !== event.factRevision) {
      throw new MemoryError('changed', MESSAGES.changed);
    }
    return row;
  }

  /**
   * Puts a forgotten fact back as it was, its revision included: nothing could touch it while it
   * was forgotten. Refused when a fact of its identifier came back since, or, unless `evenIfFull`
   * (an exchange for a fact just deleted), when the card is full.
   */
  function restore(event: EventRow, { evenIfFull }: { evenIfFull: boolean }): void {
    if (findRow(event.factId) !== undefined) throw new MemoryError('changed', MESSAGES.changed);
    if (!evenIfFull && factCount() >= MAX_MEMORY_FACTS) {
      throw new MemoryError('full', MESSAGES.fullUndo);
    }
    insertFact({
      id: event.factId,
      text: event.text,
      origin: event.origin,
      conversationId: event.factConversationId,
      revision: event.factRevision,
      ...(event.factCreatedAt === null ? {} : { createdAt: event.factCreatedAt }),
    });
  }

  /**
   * The two events of a replacement, from either of them: the old fact forgotten to make room,
   * and the new one saved; `undefined` for an event of no replacement still standing.
   */
  function replacementPair(event: EventRow): { forgotten: EventRow; saved: EventRow } | undefined {
    const pending = eq(memoryEvents.undone, false);
    if (event.kind === 'saved') {
      const forgotten = db
        .select()
        .from(memoryEvents)
        .where(
          and(
            eq(memoryEvents.kind, 'forgotten'),
            eq(memoryEvents.reason, 'make_room'),
            eq(memoryEvents.replacedBy, event.factId),
            pending,
          ),
        )
        .get();
      return forgotten === undefined ? undefined : { forgotten, saved: event };
    }
    if (event.kind !== 'forgotten' || event.replacedBy === null) return undefined;
    const saved = db
      .select()
      .from(memoryEvents)
      .where(
        and(eq(memoryEvents.kind, 'saved'), eq(memoryEvents.factId, event.replacedBy), pending),
      )
      .get();
    if (saved === undefined) throw new MemoryError('changed', MESSAGES.changed);
    return { forgotten: event, saved };
  }

  function undoEvent(event: EventRow): MemoryEvent[] {
    if (event.undone) throw new MemoryError('undone', MESSAGES.undone);
    const pair = replacementPair(event);
    if (pair !== undefined) {
      // An exchange, whether the card is full or not: the new fact goes, the old one comes back.
      unchangedSince(pair.saved);
      deleteFact(pair.saved.factId);
      restore(pair.forgotten, { evenIfFull: true });
      const other = event.id === pair.saved.id ? pair.forgotten : pair.saved;
      return [markUndone(event), markUndone(other)];
    }
    switch (event.kind) {
      case 'saved':
        unchangedSince(event);
        deleteFact(event.factId);
        break;
      case 'updated': {
        const row = unchangedSince(event);
        rewriteFact(row, event.previous ?? row.text, event.previousOrigin ?? row.origin);
        break;
      }
      case 'forgotten':
        restore(event, { evenIfFull: false });
        break;
    }
    return [markUndone(event)];
  }

  return {
    list() {
      return selectFacts()
        .orderBy(desc(memoryFacts.createdAt), desc(memoryFacts.id))
        .all()
        .map(toFact);
    },
    get(id) {
      const row = findRow(id);
      return row === undefined ? undefined : toFact(row);
    },
    count: factCount,
    same(text) {
      const wanted = sameText(text);
      const row = selectFacts()
        .all()
        .find((fact) => sameText(fact.text) === wanted);
      return row === undefined ? undefined : toFact(row);
    },
    add(text) {
      const checked = checkedText(text);
      return db.transaction(() => {
        if (factCount() >= MAX_MEMORY_FACTS) throw new MemoryError('full', MESSAGES.full);
        return toFact(insertFact({ text: checked, origin: 'manual', conversationId: null }));
      });
    },
    correct(id, text) {
      const checked = checkedText(text);
      const fact = db.transaction(() => {
        const row = requireRow(id);
        return toFact(rewriteFact(row, checked, row.origin === 'manual' ? 'manual' : 'said'));
      });
      // The old text left the card.
      afterErase();
      return fact;
    },
    remove(id) {
      const removed = db.transaction(() => {
        // A fact not on the card (unknown, or forgotten by Murphy) keeps its events: they may
        // still be undone.
        if (!deleteFact(id)) return false;
        // The lines that name the fact go with it: its own events, and the one that forgot a fact
        // to make room for it.
        db.delete(memoryEvents)
          .where(or(eq(memoryEvents.factId, id), eq(memoryEvents.replacedBy, id)))
          .run();
        return true;
      });
      if (removed) afterErase();
      return removed;
    },
    clear() {
      db.transaction(() => {
        db.delete(memoryEvents).run();
        db.delete(memoryFacts).run();
      });
      afterErase();
    },
    remember({ messageId, text, origin }) {
      const checked = checkedText(text);
      return db.transaction(() => {
        const conversationId = conversationOf(messageId);
        if (factCount() >= MAX_MEMORY_FACTS) throw new MemoryError('full', MESSAGES.fullMurphy);
        const row = insertFact({ text: checked, origin, conversationId });
        return { fact: toFact(row), event: savedEvent(messageId, row) };
      });
    },
    update({ messageId, factId, text, origin }) {
      const checked = checkedText(text);
      const written = db.transaction(() => {
        conversationOf(messageId);
        const before = requireRow(factId);
        const row = rewriteFact(before, checked, origin);
        const event = insertEvent({
          messageId,
          kind: 'updated',
          factId,
          text: row.text,
          origin: row.origin,
          previous: before.text,
          previousOrigin: before.origin,
          factRevision: row.revision,
        });
        return { fact: toFact(row), event };
      });
      // The old text left the card.
      afterErase();
      return written;
    },
    forget({ messageId, factId }) {
      const forgotten = db.transaction(() => {
        conversationOf(messageId);
        const row = requireRow(factId);
        deleteFact(row.id);
        return { event: forgottenEvent(messageId, row) };
      });
      // The fact's text left the card.
      afterErase();
      return forgotten;
    },
    replace({ messageId, factId, text, origin }) {
      const checked = checkedText(text);
      const replaced = db.transaction<{ fact: MemoryFact; events: [MemoryEvent, MemoryEvent] }>(
        () => {
          const conversationId = conversationOf(messageId);
          const old = requireRow(factId);
          deleteFact(old.id);
          const row = insertFact({ text: checked, origin, conversationId });
          const forgotten = forgottenEvent(messageId, old, row.id);
          return { fact: toFact(row), events: [forgotten, savedEvent(messageId, row)] };
        },
      );
      // The old fact's text left the card.
      afterErase();
      return replaced;
    },
    undo(eventId) {
      const undone = db.transaction(() => {
        const event = db.select().from(memoryEvents).where(eq(memoryEvents.id, eventId)).get();
        if (event === undefined) {
          throw new MemoryError('event_not_found', MESSAGES.eventNotFound);
        }
        return undoEvent(event);
      });
      // Whatever the event, its text may have come back or left: the card changed either way.
      afterErase();
      return undone;
    },
    eventsByMessage(conversationId) {
      const rows = db
        .select({ event: memoryEvents })
        .from(memoryEvents)
        .innerJoin(messages, eq(memoryEvents.messageId, messages.id))
        .where(eq(messages.conversationId, conversationId))
        .orderBy(asc(messages.seq), asc(memoryEvents.seq))
        .all();
      const byMessage = new Map<string, MemoryEvent[]>();
      for (const { event } of rows) {
        // A row this version cannot read is left out, never the whole conversation.
        const parsed = memoryEventSchema.safeParse(toEvent(event));
        if (!parsed.success) continue;
        const list = byMessage.get(event.messageId) ?? [];
        list.push(parsed.data);
        byMessage.set(event.messageId, list);
      }
      return byMessage;
    },
  };
}
