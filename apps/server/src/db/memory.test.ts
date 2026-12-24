import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
  MAX_MEMORY_FACTS,
  memoryEventSchema,
  memoryFactSchema,
  type MemoryFact,
} from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { createDb, type Db } from './client';
import { MemoryError, type MemoryRefusal } from './memory';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

/** The item at `index`, which the test knows is there. */
function nth<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`No item at ${String(index)}.`);
  return item;
}

/** The memory error `fn` throws; any other error is thrown again. */
function caught(fn: () => unknown): MemoryError {
  try {
    fn();
  } catch (error) {
    if (error instanceof MemoryError) return error;
    throw error;
  }
  throw new Error('Not refused.');
}

/** The reason `fn` was refused for. */
function refusal(fn: () => unknown): MemoryRefusal {
  return caught(fn).reason;
}

describe('MemoryStore', () => {
  let db: Db;
  let clock: number;
  /** How many identifiers are left before the next one fails; unlimited when undefined. */
  let idsLeft: number | undefined;

  beforeEach(() => {
    clock = 1_000;
    idsLeft = undefined;
    const ids = makeIds();
    db = createDb(':memory:', {
      migrationsFolder,
      // Every write moves the clock: the facts and the events never share a date.
      now: () => (clock += 10),
      newId: () => {
        if (idsLeft !== undefined && idsLeft-- <= 0) throw new Error('No more identifiers.');
        return ids();
      },
    });
  });
  afterEach(() => {
    db.close();
  });

  /** A conversation titled `title`, with one reply of Murphy. */
  function seedReply(title: string | null = 'Vacances') {
    const conversation = db.conversations.create();
    if (title !== null) db.conversations.rename(conversation.id, title);
    const message = db.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      content: 'Noté.',
      status: 'complete',
    });
    return { conversationId: conversation.id, messageId: message.id };
  }

  /** Fills the card to `count` facts added by hand. */
  function fill(count: number): MemoryFact[] {
    return Array.from({ length: count }, (_, index) =>
      db.memory.add(`Fait numéro ${String(index)}`),
    );
  }

  describe('facts added and corrected by the owner', () => {
    it('starts empty', () => {
      expect(db.memory.list()).toEqual([]);
      expect(db.memory.count()).toBe(0);
    });

    it('adds a fact by hand, trimmed, without a conversation', () => {
      const fact = db.memory.add('  Habite à Annecy  ');
      expect(memoryFactSchema.parse(fact)).toEqual({
        id: fact.id,
        text: 'Habite à Annecy',
        origin: 'manual',
        createdAt: fact.createdAt,
        updatedAt: fact.createdAt,
        conversationId: null,
        conversationTitle: null,
      });
      expect(db.memory.get(fact.id)).toEqual(fact);
      expect(db.memory.count()).toBe(1);
    });

    it('lists the most recent fact first', () => {
      const first = db.memory.add('Premier');
      const second = db.memory.add('Deuxième');
      const third = db.memory.add('Troisième');
      // A correction does not move a fact: the list follows when it was learned.
      db.memory.correct(first.id, 'Premier, corrigé');
      expect(db.memory.list().map((fact) => fact.id)).toEqual([third.id, second.id, first.id]);
    });

    it.each([
      ['empty', '   '],
      ['too long', 'x'.repeat(121)],
      ['on two lines', 'Habite\nà Annecy'],
      ['with a hidden character', 'Habite\u200b à Annecy'],
    ])('refuses a fact %s, writing nothing', (_name, text) => {
      expect(refusal(() => db.memory.add(text))).toBe('invalid');
      expect(db.memory.count()).toBe(0);
    });

    it('keeps a fact of 120 characters', () => {
      expect(db.memory.add('x'.repeat(120)).text).toHaveLength(120);
    });

    it('refuses a secret, writing nothing', () => {
      expect(refusal(() => db.memory.add('Mot de passe : soleil42'))).toBe('secret');
      expect(db.memory.count()).toBe(0);
    });

    it('refuses a fact added by hand once the card is full', () => {
      fill(MAX_MEMORY_FACTS);
      const error = caught(() => db.memory.add('Un de trop'));
      expect(error.reason).toBe('full');
      expect(error.message).toBe(
        "Ta fiche est pleine. Pour ajouter un fait à la main, supprime d'abord un fait.",
      );
      expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
    });

    it('corrects a fact: its text, `said` origin and date change, the rest stays', () => {
      const { messageId, conversationId } = seedReply();
      const { fact } = db.memory.remember({ messageId, text: 'Habite à Lyon', origin: 'inferred' });
      const corrected = db.memory.correct(fact.id, ' Habite à Annecy ');
      expect(corrected).toEqual({
        ...fact,
        text: 'Habite à Annecy',
        origin: 'said',
        updatedAt: corrected.updatedAt,
      });
      expect(corrected.updatedAt > fact.updatedAt).toBe(true);
      expect(corrected.conversationId).toBe(conversationId);
      expect(db.memory.get(fact.id)).toEqual(corrected);
    });

    it('keeps a fact added by hand `manual` when it is corrected', () => {
      const fact = db.memory.add('Préfère le tutoiement');
      const corrected = db.memory.correct(fact.id, 'Préfère le vouvoiement');
      expect(corrected).toMatchObject({
        text: 'Préfère le vouvoiement',
        origin: 'manual',
        conversationId: null,
      });
      expect(db.memory.get(fact.id)?.origin).toBe('manual');
    });

    it('makes a fact Murphy said or inferred `said` when it is corrected', () => {
      const { messageId } = seedReply();
      for (const origin of ['said', 'inferred'] as const) {
        const { fact } = db.memory.remember({ messageId, text: `Fait ${origin}`, origin });
        expect(db.memory.correct(fact.id, `Corrigé ${origin}`).origin).toBe('said');
      }
    });

    it('refuses to correct an unknown fact, or with a refused text', () => {
      const fact = db.memory.add('Habite à Annecy');
      expect(refusal(() => db.memory.correct(UNKNOWN_ID, 'Habite à Lyon'))).toBe('fact_not_found');
      expect(refusal(() => db.memory.correct(fact.id, ''))).toBe('invalid');
      expect(refusal(() => db.memory.correct(fact.id, 'Code : 1234'))).toBe('secret');
      expect(db.memory.get(fact.id)).toEqual(fact);
    });

    it('corrects a fact even when the card is full', () => {
      const fact = nth(fill(MAX_MEMORY_FACTS), 0);
      expect(db.memory.correct(fact.id, 'Corrigé').text).toBe('Corrigé');
    });

    it('removes one fact, and tells whether there was one', () => {
      const kept = db.memory.add('Gardé');
      const removed = db.memory.add('Supprimé');
      expect(db.memory.remove(removed.id)).toBe(true);
      expect(db.memory.remove(removed.id)).toBe(false);
      expect(db.memory.list()).toEqual([kept]);
    });

    it('touches no event when the fact to remove is not on the card', () => {
      const { messageId, conversationId } = seedReply();
      const old = db.memory.add('Ancien');
      const { fact, events } = db.memory.replace({
        messageId,
        factId: old.id,
        text: 'Nouveau',
        origin: 'said',
      });
      // The old fact is already forgotten: removing it finds nothing, and keeps the pair whole.
      expect(db.memory.remove(old.id)).toBe(false);
      expect(db.messages.list(conversationId)[0]?.memory).toEqual(events);
      db.memory.undo(events[0].id);
      expect(db.memory.get(old.id)).toMatchObject({ text: 'Ancien' });
      expect(db.memory.get(fact.id)).toBeUndefined();
    });

    it('removes with a fact every event that names it, and nothing else', () => {
      const { messageId, conversationId } = seedReply();
      const old = db.memory.add('Ancien secret');
      const { fact, events } = db.memory.replace({
        messageId,
        factId: old.id,
        text: 'Nouveau secret',
        origin: 'said',
      });
      const { event: updated } = db.memory.update({
        messageId,
        factId: fact.id,
        text: 'Nouveau secret, précisé',
        origin: 'said',
      });
      const { event: other } = db.memory.remember({ messageId, text: 'Autre', origin: 'said' });
      db.memory.remove(fact.id);
      // Its saved and updated events, and the event that forgot a fact to make room for it.
      expect(db.messages.list(conversationId)[0]?.memory).toEqual([other]);
      expect(JSON.stringify(db.messages.list(conversationId))).not.toContain('secret');
      for (const event of [...events, updated]) {
        expect(refusal(() => db.memory.undo(event.id))).toBe('event_not_found');
      }
    });

    it('clears the card and every event, without touching the conversations', () => {
      const { messageId, conversationId } = seedReply();
      db.memory.add('Ajouté');
      const { event: saved } = db.memory.remember({ messageId, text: 'Retenu', origin: 'said' });
      const forgottenFact = db.memory.add('Oublié');
      const { event: forgotten } = db.memory.forget({ messageId, factId: forgottenFact.id });
      db.memory.clear();
      expect(db.memory.list()).toEqual([]);
      expect(db.messages.list(conversationId)).toHaveLength(1);
      expect(db.messages.list(conversationId)[0]?.memory).toBeUndefined();
      expect(JSON.stringify(db.messages.list(conversationId))).not.toMatch(/Retenu|Oublié/);
      for (const event of [saved, forgotten]) {
        expect(refusal(() => db.memory.undo(event.id))).toBe('event_not_found');
      }
    });
  });

  describe('facts written by Murphy during a reply', () => {
    it('remembers a fact learned in the conversation of the reply, with its event', () => {
      const { messageId, conversationId } = seedReply('Vacances');
      const { fact, event } = db.memory.remember({
        messageId,
        text: ' Part en vacances en juillet ',
        origin: 'said',
      });
      expect(memoryFactSchema.parse(fact)).toMatchObject({
        text: 'Part en vacances en juillet',
        origin: 'said',
        conversationId,
        conversationTitle: 'Vacances',
      });
      expect(memoryEventSchema.parse(event)).toEqual({
        id: event.id,
        kind: 'saved',
        factId: fact.id,
        text: 'Part en vacances en juillet',
        undone: false,
      });
      expect(db.memory.list()).toEqual([fact]);
    });

    it('finds the fact of the card that says the same, whatever its case, accents, spaces or final dot (#527)', () => {
      const brest = db.memory.add('Habite à Brest');
      db.memory.add('Aime le far');
      for (const text of ['Habite à Brest', ' habite  a BREST. ', 'Habite à Brest !']) {
        expect(db.memory.same(text)).toEqual(brest);
      }
      expect(db.memory.same('Habite à Brest-Centre')).toBeUndefined();
      expect(db.memory.same('Habitait à Brest')).toBeUndefined();
    });

    it('keeps an inferred origin, and a null title for a conversation without one', () => {
      const { messageId } = seedReply(null);
      const { fact } = db.memory.remember({ messageId, text: 'Aime le far', origin: 'inferred' });
      expect(fact).toMatchObject({ origin: 'inferred', conversationTitle: null });
    });

    it('refuses to remember a secret, a bad text, or once the card is full, writing nothing', () => {
      const { messageId, conversationId } = seedReply();
      expect(
        refusal(() => db.memory.remember({ messageId, text: 'CVV 123', origin: 'said' })),
      ).toBe('secret');
      expect(refusal(() => db.memory.remember({ messageId, text: '', origin: 'said' }))).toBe(
        'invalid',
      );
      fill(MAX_MEMORY_FACTS);
      expect(refusal(() => db.memory.remember({ messageId, text: 'Encore', origin: 'said' }))).toBe(
        'full',
      );
      expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
      expect(db.messages.list(conversationId)[0]?.memory).toBeUndefined();
    });

    it('refuses to write for a message of the owner', () => {
      const { conversationId } = seedReply();
      const question = db.messages.append({
        conversationId,
        role: 'user',
        content: 'Retiens ça',
        status: 'complete',
      });
      expect(
        refusal(() =>
          db.memory.remember({ messageId: question.id, text: 'Retenu', origin: 'said' }),
        ),
      ).toBe('message_not_found');
      const fact = db.memory.add('Ajouté');
      expect(refusal(() => db.memory.forget({ messageId: question.id, factId: fact.id }))).toBe(
        'message_not_found',
      );
      expect(db.memory.list()).toEqual([fact]);
    });

    it('refuses to write for a message that is gone', () => {
      const { messageId, conversationId } = seedReply();
      db.conversations.remove(conversationId);
      expect(refusal(() => db.memory.remember({ messageId, text: 'Retenu', origin: 'said' }))).toBe(
        'message_not_found',
      );
      expect(db.memory.count()).toBe(0);
    });

    it('updates a fact, keeping the previous text in the event', () => {
      const { messageId, conversationId } = seedReply();
      const original = db.memory.add('Habite à Lyon');
      const { fact, event } = db.memory.update({
        messageId,
        factId: original.id,
        text: 'Habite à Annecy',
        origin: 'said',
      });
      expect(fact).toEqual({
        ...original,
        text: 'Habite à Annecy',
        origin: 'said',
        updatedAt: fact.updatedAt,
      });
      expect(memoryEventSchema.parse(event)).toEqual({
        id: event.id,
        kind: 'updated',
        factId: original.id,
        text: 'Habite à Annecy',
        previous: 'Habite à Lyon',
        undone: false,
      });
      expect(db.messages.list(conversationId)[0]?.memory).toEqual([event]);
    });

    it('gives an updated fact the origin it is given, never the old one', () => {
      const { messageId } = seedReply();
      const original = db.memory.add('Habite à Lyon');
      const { fact } = db.memory.update({
        messageId,
        factId: original.id,
        text: 'Habite à Annecy',
        origin: 'inferred',
      });
      expect(fact.origin).toBe('inferred');
    });

    it('refuses to update an unknown fact, or with a refused text', () => {
      const { messageId } = seedReply();
      const original = db.memory.add('Habite à Lyon');
      expect(
        refusal(() =>
          db.memory.update({
            messageId,
            factId: UNKNOWN_ID,
            text: 'Habite à Annecy',
            origin: 'said',
          }),
        ),
      ).toBe('fact_not_found');
      expect(
        refusal(() =>
          db.memory.update({ messageId, factId: original.id, text: 'PIN 1234', origin: 'said' }),
        ),
      ).toBe('secret');
      expect(db.memory.get(original.id)).toEqual(original);
    });

    it('forgets a fact, keeping its text in the event', () => {
      const { messageId, conversationId } = seedReply();
      const original = db.memory.add('Aime le jazz');
      const { event } = db.memory.forget({ messageId, factId: original.id });
      expect(memoryEventSchema.parse(event)).toEqual({
        id: event.id,
        kind: 'forgotten',
        factId: original.id,
        text: 'Aime le jazz',
        undone: false,
      });
      expect(db.memory.get(original.id)).toBeUndefined();
      expect(db.messages.list(conversationId)[0]?.memory).toEqual([event]);
      expect(refusal(() => db.memory.forget({ messageId, factId: original.id }))).toBe(
        'fact_not_found',
      );
    });

    it('lists the events of a reply in the order they happened', () => {
      const { messageId, conversationId } = seedReply();
      const { fact, event: saved } = db.memory.remember({
        messageId,
        text: 'Habite à Lyon',
        origin: 'said',
      });
      const { event: updated } = db.memory.update({
        messageId,
        factId: fact.id,
        text: 'Habite à Annecy',
        origin: 'said',
      });
      const { event: forgotten } = db.memory.forget({ messageId, factId: fact.id });
      expect(db.messages.list(conversationId)[0]?.memory).toEqual([saved, updated, forgotten]);
    });
  });

  describe('replacing a fact when the card is full', () => {
    it('forgets a fact and remembers the new one in one go, with both events', () => {
      const { messageId, conversationId } = seedReply();
      const facts = fill(MAX_MEMORY_FACTS);
      const old = nth(facts, 3);
      const { fact, events } = db.memory.replace({
        messageId,
        factId: old.id,
        text: 'Habite à Annecy',
        origin: 'said',
      });
      expect(fact).toMatchObject({ text: 'Habite à Annecy', origin: 'said', conversationId });
      expect(events.map((event) => memoryEventSchema.parse(event))).toEqual([
        {
          id: events[0].id,
          kind: 'forgotten',
          factId: old.id,
          text: old.text,
          reason: 'make_room',
          replacedBy: fact.id,
          undone: false,
        },
        {
          id: events[1].id,
          kind: 'saved',
          factId: fact.id,
          text: 'Habite à Annecy',
          undone: false,
        },
      ]);
      expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
      expect(db.memory.get(old.id)).toBeUndefined();
      expect(db.messages.list(conversationId)[0]?.memory).toEqual(events);
    });

    it.each([
      ['a secret', 'Mot de passe : soleil42', 'secret'],
      ['a text too long', 'x'.repeat(121), 'invalid'],
      ['a text on two lines', 'Habite\nà Annecy', 'invalid'],
    ] as const)('forgets nothing when the new fact is %s', (_name, text, reason) => {
      const { messageId, conversationId } = seedReply();
      const facts = fill(MAX_MEMORY_FACTS);
      const old = nth(facts, 0);
      expect(
        refusal(() => db.memory.replace({ messageId, factId: old.id, text, origin: 'said' })),
      ).toBe(reason);
      expect(db.memory.get(old.id)).toEqual(old);
      expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
      expect(db.messages.list(conversationId)[0]?.memory).toBeUndefined();
    });

    it('saves nothing when the fact to forget is unknown', () => {
      const { messageId } = seedReply();
      fill(MAX_MEMORY_FACTS);
      expect(
        refusal(() =>
          db.memory.replace({ messageId, factId: UNKNOWN_ID, text: 'Nouveau', origin: 'said' }),
        ),
      ).toBe('fact_not_found');
      expect(db.memory.list().some((fact) => fact.text === 'Nouveau')).toBe(false);
    });

    it('keeps everything as it was when it fails midway', () => {
      const { messageId, conversationId } = seedReply();
      const facts = fill(MAX_MEMORY_FACTS);
      const old = nth(facts, 0);
      const before = db.memory.list();
      // The old fact is forgotten and the new one saved, then no identifier is left for the events.
      idsLeft = 1;
      expect(() =>
        db.memory.replace({ messageId, factId: old.id, text: 'Nouveau', origin: 'said' }),
      ).toThrow('No more identifiers.');
      idsLeft = undefined;
      expect(db.memory.list()).toEqual(before);
      expect(db.messages.list(conversationId)[0]?.memory).toBeUndefined();
    });

    it('also replaces a fact when the card has room', () => {
      const { messageId } = seedReply();
      const old = db.memory.add('Ancien');
      const { fact } = db.memory.replace({
        messageId,
        factId: old.id,
        text: 'Nouveau',
        origin: 'said',
      });
      expect(db.memory.list()).toEqual([fact]);
    });
  });

  describe('undo', () => {
    it('undoes a saved fact by removing it alone', () => {
      const { messageId, conversationId } = seedReply();
      const kept = db.memory.add('Gardé');
      const { event } = db.memory.remember({ messageId, text: 'Retenu', origin: 'said' });
      expect(db.memory.undo(event.id)).toEqual([{ ...event, undone: true }]);
      expect(db.memory.list()).toEqual([kept]);
      expect(db.messages.list(conversationId)[0]?.memory).toEqual([{ ...event, undone: true }]);
    });

    it('undoes an update by putting the previous text and origin back', () => {
      const { messageId } = seedReply();
      const original = db.memory.add('Habite à Lyon');
      const { event } = db.memory.update({
        messageId,
        factId: original.id,
        text: 'Habite à Annecy',
        origin: 'inferred',
      });
      expect(db.memory.undo(event.id)).toEqual([{ ...event, undone: true }]);
      expect(db.memory.get(original.id)).toMatchObject({
        text: 'Habite à Lyon',
        origin: 'manual',
        createdAt: original.createdAt,
      });
    });

    it('puts `manual` back when undoing an update of a corrected fact added by hand', () => {
      const { messageId } = seedReply();
      const fact = db.memory.add('Habite à Lyon');
      db.memory.correct(fact.id, 'Habite à Grenoble');
      const { event } = db.memory.update({
        messageId,
        factId: fact.id,
        text: 'Habite à Annecy',
        origin: 'said',
      });
      db.memory.undo(event.id);
      expect(db.memory.get(fact.id)).toMatchObject({
        text: 'Habite à Grenoble',
        origin: 'manual',
      });
    });

    it('undoes a forgotten fact by putting it back as it was', () => {
      const { messageId, conversationId } = seedReply('Musique');
      const { fact } = db.memory.remember({ messageId, text: 'Aime le jazz', origin: 'inferred' });
      const { event } = db.memory.forget({ messageId, factId: fact.id });
      expect(db.memory.undo(event.id)).toEqual([{ ...event, undone: true }]);
      expect(db.memory.get(fact.id)).toEqual({
        ...fact,
        updatedAt: db.memory.get(fact.id)?.updatedAt,
      });
      expect(db.memory.get(fact.id)?.conversationId).toBe(conversationId);
    });

    it('puts a forgotten fact back without its conversation once it is deleted', () => {
      const learned = seedReply('Musique');
      const { fact } = db.memory.remember({
        messageId: learned.messageId,
        text: 'Aime le jazz',
        origin: 'said',
      });
      const later = seedReply('Autre');
      const { event } = db.memory.forget({ messageId: later.messageId, factId: fact.id });
      db.conversations.remove(learned.conversationId);
      db.memory.undo(event.id);
      expect(db.memory.get(fact.id)).toMatchObject({
        conversationId: null,
        conversationTitle: null,
      });
    });

    it('refuses to put a forgotten fact back into a full card', () => {
      const { messageId, conversationId } = seedReply();
      const original = db.memory.add('Aime le jazz');
      const { event } = db.memory.forget({ messageId, factId: original.id });
      fill(MAX_MEMORY_FACTS);
      expect(refusal(() => db.memory.undo(event.id))).toBe('full');
      expect(db.memory.get(original.id)).toBeUndefined();
      expect(db.messages.list(conversationId)[0]?.memory).toEqual([event]);
    });

    it('undoes a replacement by an exchange, even when the card is full', () => {
      const { messageId, conversationId } = seedReply();
      const facts = fill(MAX_MEMORY_FACTS);
      const old = nth(facts, 5);
      const { fact, events } = db.memory.replace({
        messageId,
        factId: old.id,
        text: 'Nouveau',
        origin: 'said',
      });
      const [forgotten, saved] = events;
      expect(db.memory.undo(forgotten.id)).toEqual([
        { ...forgotten, undone: true },
        { ...saved, undone: true },
      ]);
      expect(db.memory.get(fact.id)).toBeUndefined();
      expect(db.memory.get(old.id)).toMatchObject({ text: old.text, origin: 'manual' });
      expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
      expect(db.messages.list(conversationId)[0]?.memory?.map((event) => event.undone)).toEqual([
        true,
        true,
      ]);
    });

    it('undoes a replacement by an exchange when the card has room', () => {
      const { messageId } = seedReply();
      const old = db.memory.add('Ancien');
      const other = db.memory.add('Autre');
      const { fact, events } = db.memory.replace({
        messageId,
        factId: old.id,
        text: 'Nouveau',
        origin: 'said',
      });
      db.memory.remove(other.id);
      db.memory.undo(events[0].id);
      expect(db.memory.list().map((item) => item.text)).toEqual(['Ancien']);
      expect(db.memory.get(fact.id)).toBeUndefined();
    });

    it.each([
      ['forgotten', 'corrected', 'changed', 0],
      ['saved', 'corrected', 'changed', 1],
      ['forgotten', 'removed', 'event_not_found', 0],
      ['saved', 'removed', 'event_not_found', 1],
    ] as const)(
      'refuses to undo the %s half of a replacement whose new fact was %s since',
      (_half, change, reason, index) => {
        const { messageId } = seedReply();
        const old = db.memory.add('Ancien');
        const { fact, events } = db.memory.replace({
          messageId,
          factId: old.id,
          text: 'Nouveau',
          origin: 'said',
        });
        if (change === 'corrected') db.memory.correct(fact.id, 'Corrigé');
        else db.memory.remove(fact.id);
        const before = db.memory.list();
        expect(refusal(() => db.memory.undo(nth(events, index).id))).toBe(reason);
        expect(db.memory.list()).toEqual(before);
        expect(db.memory.get(old.id)).toBeUndefined();
      },
    );

    it('undoes the saved half of a replacement by the same exchange', () => {
      const { messageId, conversationId } = seedReply();
      const facts = fill(MAX_MEMORY_FACTS);
      const old = nth(facts, 7);
      const { fact, events } = db.memory.replace({
        messageId,
        factId: old.id,
        text: 'Nouveau',
        origin: 'said',
      });
      const [forgotten, saved] = events;
      // The event asked for first, then the one taken back with it.
      expect(db.memory.undo(saved.id)).toEqual([
        { ...saved, undone: true },
        { ...forgotten, undone: true },
      ]);
      expect(db.memory.get(fact.id)).toBeUndefined();
      expect(db.memory.get(old.id)).toMatchObject({ text: old.text, createdAt: old.createdAt });
      expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
      expect(db.messages.list(conversationId)[0]?.memory?.map((event) => event.undone)).toEqual([
        true,
        true,
      ]);
      expect(refusal(() => db.memory.undo(forgotten.id))).toBe('undone');
    });

    it('undoes a chain of replacements, the last reply first', () => {
      const first = seedReply();
      const second = seedReply();
      const a = db.memory.add('A');
      const { fact: b, events: firstEvents } = db.memory.replace({
        messageId: first.messageId,
        factId: a.id,
        text: 'B',
        origin: 'said',
      });
      const { fact: c, events: secondEvents } = db.memory.replace({
        messageId: second.messageId,
        factId: b.id,
        text: 'C',
        origin: 'said',
      });
      db.memory.undo(secondEvents[0].id);
      expect(db.memory.list().map((fact) => fact.text)).toEqual(['B']);
      // B came back as the first reply left it: nothing could touch it while it was forgotten.
      db.memory.undo(firstEvents[1].id);
      expect(db.memory.list()).toEqual([expect.objectContaining({ id: a.id, text: 'A' })]);
      expect(db.memory.get(c.id)).toBeUndefined();
    });

    it.each([
      ['corrected', 'changed'],
      ['removed', 'event_not_found'],
    ] as const)('refuses to undo a saved fact %s since', (change, reason) => {
      const { messageId } = seedReply();
      const { fact, event } = db.memory.remember({ messageId, text: 'Retenu', origin: 'said' });
      if (change === 'corrected') db.memory.correct(fact.id, 'Corrigé');
      else db.memory.remove(fact.id);
      const before = db.memory.list();
      expect(refusal(() => db.memory.undo(event.id))).toBe(reason);
      expect(db.memory.list()).toEqual(before);
    });

    it('refuses to undo an update once the fact changed again, even back to the same text', () => {
      const { messageId } = seedReply();
      const original = db.memory.add('Habite à Lyon');
      const { event } = db.memory.update({
        messageId,
        factId: original.id,
        text: 'Habite à Annecy',
        origin: 'said',
      });
      db.memory.update({ messageId, factId: original.id, text: 'Habite à Annecy', origin: 'said' });
      expect(refusal(() => db.memory.undo(event.id))).toBe('changed');
      expect(db.memory.get(original.id)?.text).toBe('Habite à Annecy');
    });

    it('refuses to undo an update of a fact removed since: the event went with it', () => {
      const { messageId } = seedReply();
      const original = db.memory.add('Habite à Lyon');
      const { event } = db.memory.update({
        messageId,
        factId: original.id,
        text: 'Habite ici',
        origin: 'said',
      });
      db.memory.remove(original.id);
      expect(refusal(() => db.memory.undo(event.id))).toBe('event_not_found');
      expect(db.memory.count()).toBe(0);
    });

    it('refuses to undo a saved fact once a later event touched it', () => {
      const { messageId } = seedReply();
      const { fact, event } = db.memory.remember({ messageId, text: 'Retenu', origin: 'said' });
      const { event: updated } = db.memory.update({
        messageId,
        factId: fact.id,
        text: 'Changé',
        origin: 'said',
      });
      db.memory.undo(updated.id);
      // Back to the same text, but it did change since.
      expect(refusal(() => db.memory.undo(event.id))).toBe('changed');
    });

    it('refuses to undo twice, or an unknown event', () => {
      const { messageId } = seedReply();
      const { event } = db.memory.remember({ messageId, text: 'Retenu', origin: 'said' });
      db.memory.undo(event.id);
      expect(refusal(() => db.memory.undo(event.id))).toBe('undone');
      expect(refusal(() => db.memory.undo(UNKNOWN_ID))).toBe('event_not_found');
    });
  });

  describe('when a conversation is deleted', () => {
    it('keeps its facts, without the conversation, and drops the events of its replies', () => {
      const { messageId, conversationId } = seedReply('Vacances');
      const { fact, event } = db.memory.remember({ messageId, text: 'Retenu', origin: 'said' });
      db.conversations.remove(conversationId);
      expect(db.memory.get(fact.id)).toEqual({
        ...fact,
        conversationId: null,
        conversationTitle: null,
      });
      expect(refusal(() => db.memory.undo(event.id))).toBe('event_not_found');
    });
  });
});

describe('the table of the memory events', () => {
  it('finds the event that forgot a fact to make room for another by an index (#527)', () => {
    const sqlite = new Database(':memory:');
    onTestFinished(() => {
      sqlite.close();
    });
    migrate(drizzle(sqlite), { migrationsFolder });
    const plan = sqlite
      .prepare('EXPLAIN QUERY PLAN SELECT id FROM memory_events WHERE replaced_by = ?')
      .all('x') as { detail: string }[];
    expect(plan.map((step) => step.detail).join(' ')).toContain('memory_events_replaced_by_idx');
  });
});
