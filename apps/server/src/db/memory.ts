import {
  MAX_MEMORY_FACT_LENGTH,
  MAX_MEMORY_FACTS,
  memoryEventSchema,
  memoryFactTextSchema,
  type MemoryEvent,
  type MemoryFact,
  type MemoryOrigin,
} from '@murphy/shared';
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import { findSecret } from '../memory/secrets.js';
import type { DrizzleDb } from './client';
import { conversations, memoryEvents, memoryFacts, messages } from './schema';

/**
 * Why the memory refused a write: a text it does not take (`invalid`, `secret`), a full card, a
 * fact, event or message it does not hold, or an undo it can no longer do (the fact `changed`
 * since, or the event is already `undone`).
 */
export type MemoryRefusal = 'invalid' | 'secret' | 'full' | 'not_found' | 'changed' | 'undone';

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

/** The origins of a fact Murphy writes: `manual` belongs to the owner. */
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
  /** A fact corrected by the owner: it becomes `said`. */
  correct(id: string, text: string): MemoryFact;
  /** Removes a fact; `false` when there was none. */
  remove(id: string): boolean;
  /** Empties the card; the conversations, and the lines under the replies, stay. */
  clear(): void;
  /** Murphy saves a fact learned in the conversation of the reply `messageId`. */
  remember(input: { messageId: string; text: string; origin: MurphyOrigin }): MemoryWrite;
  /** Murphy rewrites a fact; without `origin`, the fact keeps its own. */
  update(input: {
    messageId: string;
    factId: string;
    text: string;
    origin?: MurphyOrigin;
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

const MESSAGES = {
  invalid: INVALID_FACT_TEXT,
  secret:
    "Ce fait ressemble à un mot de passe, un code, un numéro de carte ou une clé : il n'est pas enregistré.",
  full: "Ta fiche est pleine. Pour ajouter un fait à la main, supprime d'abord un fait.",
  fullMurphy: 'Ta fiche est pleine.',
  fullUndo: "Ta fiche est pleine : supprime d'abord un fait pour remettre celui-ci.",
  factNotFound: 'Fait introuvable.',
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

export function createMemoryStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
): MemoryStore {
  function findRow(id: string): FactWithTitle | undefined {
    return db
      .select(factColumns)
      .from(memoryFacts)
      .leftJoin(conversations, eq(memoryFacts.conversationId, conversations.id))
      .where(eq(memoryFacts.id, id))
      .get();
  }

  function requireRow(id: string): FactWithTitle {
    const row = findRow(id);
    if (row === undefined) throw new MemoryError('not_found', MESSAGES.factNotFound);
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

  /** The conversation of a reply, which the facts Murphy saves during it are learned in. */
  function conversationOf(messageId: string): string {
    const row = db
      .select({ conversationId: messages.conversationId })
      .from(messages)
      .where(eq(messages.id, messageId))
      .get();
    if (row === undefined) throw new MemoryError('not_found', MESSAGES.messageNotFound);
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

  function deleteFact(id: string): boolean {
    return db.delete(memoryFacts).where(eq(memoryFacts.id, id)).run().changes > 0;
  }

  /** The event of a fact forgotten, deleted already: what it takes to put the fact back. */
  function forgottenEvent(
    messageId: string,
    row: FactRow,
    replacement?: { replacedBy: string },
  ): MemoryEvent {
    return insertEvent({
      messageId,
      kind: 'forgotten',
      factId: row.id,
      text: row.text,
      origin: row.origin,
      factRevision: row.revision,
      factCreatedAt: row.createdAt,
      factConversationId: row.conversationId,
      ...(replacement === undefined ? {} : { reason: 'make_room', ...replacement }),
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
   * Puts a forgotten fact back as it was, unless a fact of its identifier came back since; into a
   * full card only when `exchanged` for a fact just deleted.
   */
  function restore(event: EventRow, exchanged: boolean): void {
    if (findRow(event.factId) !== undefined) throw new MemoryError('changed', MESSAGES.changed);
    if (!exchanged && factCount() >= MAX_MEMORY_FACTS) {
      throw new MemoryError('full', MESSAGES.fullUndo);
    }
    insertFact({
      id: event.factId,
      text: event.text,
      origin: event.origin,
      conversationId: event.factConversationId,
      revision: event.factRevision + 1,
      ...(event.factCreatedAt === null ? {} : { createdAt: event.factCreatedAt }),
    });
  }

  /** The event, not undone, that saved `factId`: the new fact of a replacement. */
  function savedEventOf(factId: string): EventRow | undefined {
    return db
      .select()
      .from(memoryEvents)
      .where(
        and(
          eq(memoryEvents.kind, 'saved'),
          eq(memoryEvents.factId, factId),
          eq(memoryEvents.undone, false),
        ),
      )
      .get();
  }

  /** The event, not undone, that forgot a fact to make room for `factId`. */
  function replacementOf(factId: string): EventRow | undefined {
    return db
      .select()
      .from(memoryEvents)
      .where(
        and(
          eq(memoryEvents.kind, 'forgotten'),
          eq(memoryEvents.reason, 'make_room'),
          eq(memoryEvents.replacedBy, factId),
          eq(memoryEvents.undone, false),
        ),
      )
      .get();
  }

  /**
   * Undoes a replacement, from either of its two events: the new fact goes and the old one comes
   * back, whether the card is full or not; refused when either changed since.
   */
  function exchange(forgotten: EventRow, saved: EventRow): void {
    unchangedSince(saved);
    deleteFact(saved.factId);
    restore(forgotten, true);
  }

  function undoEvent(event: EventRow): MemoryEvent[] {
    if (event.undone) throw new MemoryError('undone', MESSAGES.undone);
    switch (event.kind) {
      case 'saved': {
        const forgotten = replacementOf(event.factId);
        if (forgotten !== undefined) {
          exchange(forgotten, event);
          return [markUndone(event), markUndone(forgotten)];
        }
        unchangedSince(event);
        deleteFact(event.factId);
        return [markUndone(event)];
      }
      case 'updated': {
        const row = unchangedSince(event);
        rewriteFact(row, event.previous ?? row.text, event.previousOrigin ?? row.origin);
        return [markUndone(event)];
      }
      case 'forgotten': {
        if (event.reason !== 'make_room' || event.replacedBy === null) {
          restore(event, false);
          return [markUndone(event)];
        }
        const saved = savedEventOf(event.replacedBy);
        if (saved === undefined) throw new MemoryError('changed', MESSAGES.changed);
        exchange(event, saved);
        return [markUndone(event), markUndone(saved)];
      }
    }
  }

  return {
    list() {
      return db
        .select(factColumns)
        .from(memoryFacts)
        .leftJoin(conversations, eq(memoryFacts.conversationId, conversations.id))
        .orderBy(desc(memoryFacts.createdAt), desc(memoryFacts.id))
        .all()
        .map(toFact);
    },
    get(id) {
      const row = findRow(id);
      return row === undefined ? undefined : toFact(row);
    },
    count: factCount,
    add(text) {
      const checked = checkedText(text);
      return db.transaction(() => {
        if (factCount() >= MAX_MEMORY_FACTS) throw new MemoryError('full', MESSAGES.full);
        return toFact(insertFact({ text: checked, origin: 'manual', conversationId: null }));
      });
    },
    correct(id, text) {
      const checked = checkedText(text);
      return db.transaction(() => toFact(rewriteFact(requireRow(id), checked, 'said')));
    },
    remove: deleteFact,
    clear() {
      db.delete(memoryFacts).run();
    },
    remember({ messageId, text, origin }) {
      const checked = checkedText(text);
      return db.transaction(() => {
        const conversationId = conversationOf(messageId);
        if (factCount() >= MAX_MEMORY_FACTS) throw new MemoryError('full', MESSAGES.fullMurphy);
        const row = insertFact({ text: checked, origin, conversationId });
        const event = insertEvent({
          messageId,
          kind: 'saved',
          factId: row.id,
          text: row.text,
          origin: row.origin,
          factRevision: row.revision,
        });
        return { fact: toFact(row), event };
      });
    },
    update({ messageId, factId, text, origin }) {
      const checked = checkedText(text);
      return db.transaction(() => {
        conversationOf(messageId);
        const before = requireRow(factId);
        const row = rewriteFact(before, checked, origin ?? before.origin);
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
    },
    forget({ messageId, factId }) {
      return db.transaction(() => {
        conversationOf(messageId);
        const row = requireRow(factId);
        deleteFact(row.id);
        return { event: forgottenEvent(messageId, row) };
      });
    },
    replace({ messageId, factId, text, origin }) {
      const checked = checkedText(text);
      return db.transaction(() => {
        const conversationId = conversationOf(messageId);
        const old = requireRow(factId);
        deleteFact(old.id);
        const row = insertFact({ text: checked, origin, conversationId });
        const forgotten = forgottenEvent(messageId, old, { replacedBy: row.id });
        const saved = insertEvent({
          messageId,
          kind: 'saved',
          factId: row.id,
          text: row.text,
          origin: row.origin,
          factRevision: row.revision,
        });
        return { fact: toFact(row), events: [forgotten, saved] };
      });
    },
    undo(eventId) {
      return db.transaction(() => {
        const event = db.select().from(memoryEvents).where(eq(memoryEvents.id, eventId)).get();
        if (event === undefined) throw new MemoryError('not_found', MESSAGES.eventNotFound);
        return undoEvent(event);
      });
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
