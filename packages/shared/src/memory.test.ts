import { describe, expect, expectTypeOf, it } from 'vitest';
import { ZodError } from 'zod';
import {
  MAX_MEMORY_FACT_LENGTH,
  MAX_MEMORY_FACTS,
  memoryEventSchema,
  memoryFactRequestSchema,
  memoryFactSchema,
  memoryFactTextSchema,
  memoryListResponseSchema,
  memoryOriginSchema,
  messageMemorySchema,
  undoMemoryEventResponseSchema,
  type MemoryEvent,
} from './memory';

const FACT_ID = '00000000-0000-4000-8000-000000000001';
const CONVERSATION_ID = '00000000-0000-4000-8000-000000000002';
const EVENT_ID = '00000000-0000-4000-8000-000000000003';
const DATE = '2026-12-03T10:00:00.000Z';

/** A fact learned in a conversation. */
const fact = {
  id: FACT_ID,
  text: 'Habite à Annecy',
  origin: 'said',
  createdAt: DATE,
  updatedAt: DATE,
  conversationId: CONVERSATION_ID,
  conversationTitle: 'Week-end au lac',
};

/** Murphy saved a fact. */
const saved = {
  id: EVENT_ID,
  kind: 'saved',
  factId: FACT_ID,
  text: 'Habite à Annecy',
  undone: false,
};

const HIDDEN: [string, string][] = [
  ['a line feed', '\n'],
  ['a carriage return', '\r'],
  ['a tab', '\t'],
  ['a line separator', '\u2028'],
  ['a paragraph separator', '\u2029'],
  ['a null character', '\u0000'],
  ['a bidi override', '\u202E'],
  ['a bidi isolate', '\u2066'],
  ['a zero-width space', '\u200B'],
  ['a soft hyphen', '\u00AD'],
  ['a combining grapheme joiner', '\u034F'],
  ['a variation selector but VS16', '\uFE00'],
  ['the text variation selector VS15', '\uFE0E'],
  ['a supplementary variation selector', '\u{E0100}'],
  ['a tag character', '\u{E0041}'],
  ['a Hangul choseong filler', '\u115F'],
  ['a Hangul jungseong filler', '\u1160'],
  ['a Hangul filler', '\u3164'],
  ['a half-width Hangul filler', '\uFFA0'],
  ['a blank Braille pattern', '\u2800'],
  ['a Mongolian free variation selector', '\u180B'],
  ['a private-use character', '\uE000'],
  ['an unassigned code point', '\u0378'],
  ['a lone surrogate', '\uD800'],
];

describe('memoryFactTextSchema', () => {
  it('accepts a short sentence, trimmed', () => {
    expect(memoryFactTextSchema.parse('  Habite à Annecy  ')).toBe('Habite à Annecy');
  });

  it('holds MAX_MEMORY_FACT_LENGTH characters at most, counted in code points', () => {
    expect(MAX_MEMORY_FACT_LENGTH).toBe(120);
    expect(memoryFactTextSchema.parse('a'.repeat(120))).toHaveLength(120);
    expect(memoryFactTextSchema.parse('😀'.repeat(120))).toBe('😀'.repeat(120));
    expect(() => memoryFactTextSchema.parse('a'.repeat(121))).toThrow(ZodError);
  });

  it('refuses an empty or blank text', () => {
    expect(() => memoryFactTextSchema.parse('')).toThrow(ZodError);
    expect(() => memoryFactTextSchema.parse('   ')).toThrow(ZodError);
  });

  it.each(HIDDEN)('refuses %s inside the text', (_name, hidden) => {
    expect(() => memoryFactTextSchema.parse(`Habite${hidden} à Annecy`)).toThrow(ZodError);
  });

  it('keeps the zero-width joiners that Persian, Indic scripts and emoji need, like the sources', () => {
    const text = 'Aime la famille \u{1F468}\u200D\u{1F469}\u200D\u{1F467} et می\u200C';
    expect(memoryFactTextSchema.parse(text)).toBe(text);
  });

  it('keeps the emoji variation selector VS16 that colours a heart or a sign', () => {
    const text = 'Aime le rouge ❤\uFE0F et le ski ⛷\uFE0F';
    expect(memoryFactTextSchema.parse(text)).toBe(text);
  });
});

describe('memoryOriginSchema', () => {
  it('pins the three origins of a fact', () => {
    expect(memoryOriginSchema.options).toEqual(['said', 'inferred', 'manual']);
  });

  it('refuses an unknown origin', () => {
    expect(() => memoryOriginSchema.parse('guessed')).toThrow(ZodError);
  });
});

describe('memoryFactSchema', () => {
  it('pins MAX_MEMORY_FACTS', () => {
    expect(MAX_MEMORY_FACTS).toBe(100);
  });

  it('accepts a fact learned in a conversation', () => {
    expect(memoryFactSchema.parse(fact)).toEqual(fact);
  });

  it('accepts a fact added by hand, or whose conversation is deleted', () => {
    const orphan = { ...fact, origin: 'manual', conversationId: null, conversationTitle: null };
    expect(memoryFactSchema.parse(orphan)).toEqual(orphan);
  });

  it('accepts a conversation without a title', () => {
    expect(memoryFactSchema.parse({ ...fact, conversationTitle: null })).toMatchObject({
      conversationTitle: null,
    });
  });

  it('refuses a fact whose text breaks the rules of a fact', () => {
    expect(() => memoryFactSchema.parse({ ...fact, text: 'a'.repeat(121) })).toThrow(ZodError);
    expect(() => memoryFactSchema.parse({ ...fact, text: 'Habite\nà Annecy' })).toThrow(ZodError);
  });

  it('refuses an unknown origin, a malformed id or date', () => {
    expect(() => memoryFactSchema.parse({ ...fact, origin: 'guessed' })).toThrow(ZodError);
    expect(() => memoryFactSchema.parse({ ...fact, id: '42' })).toThrow(ZodError);
    expect(() => memoryFactSchema.parse({ ...fact, conversationId: '42' })).toThrow(ZodError);
    expect(() => memoryFactSchema.parse({ ...fact, updatedAt: 'hier' })).toThrow(ZodError);
  });
});

describe('memoryEventSchema', () => {
  it('accepts a saved, an updated and a forgotten fact', () => {
    const updated = {
      ...saved,
      kind: 'updated',
      text: 'Habite à Lyon',
      previous: 'Habite à Annecy',
    };
    const forgotten = { ...saved, kind: 'forgotten', undone: true };
    for (const event of [saved, updated, forgotten]) {
      expect(memoryEventSchema.parse(event)).toEqual(event);
    }
  });

  it('requires the former text of an updated fact', () => {
    expect(() => memoryEventSchema.parse({ ...saved, kind: 'updated' })).toThrow(ZodError);
    expect(() =>
      memoryEventSchema.parse({ ...saved, kind: 'updated', previous: 'a'.repeat(121) }),
    ).toThrow(ZodError);
  });

  it('keeps the former text for an updated fact only', () => {
    expect(memoryEventSchema.parse({ ...saved, previous: 'Habite à Lyon' })).toEqual(saved);
  });

  it('says a fact was forgotten to make room, and for which fact', () => {
    const madeRoom = {
      ...saved,
      kind: 'forgotten',
      reason: 'make_room',
      replacedBy: CONVERSATION_ID,
    };
    expect(memoryEventSchema.parse(madeRoom)).toEqual(madeRoom);
    const plain = memoryEventSchema.parse({ ...saved, kind: 'forgotten' });
    expect(plain).not.toHaveProperty('reason');
    expect(plain).not.toHaveProperty('replacedBy');
  });

  it('types the reason and the replacing fact of a forgotten fact', () => {
    type Forgotten = Extract<MemoryEvent, { kind: 'forgotten' }>;
    expectTypeOf<Forgotten['reason']>().toEqualTypeOf<'make_room' | undefined>();
    expectTypeOf<Forgotten['replacedBy']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Extract<MemoryEvent, { kind: 'updated' }>['previous']>().toEqualTypeOf<string>();
  });

  it('reads a reason this version does not know as none, the event kept', () => {
    const event = memoryEventSchema.parse({
      ...saved,
      kind: 'forgotten',
      reason: 'too_old',
      replacedBy: CONVERSATION_ID,
    });
    expect(event).toMatchObject({ kind: 'forgotten', replacedBy: CONVERSATION_ID });
    expect(event).not.toHaveProperty('reason');
    expect(messageMemorySchema.parse([{ ...saved, kind: 'forgotten', reason: 42 }])).toEqual([
      { ...saved, kind: 'forgotten' },
    ]);
  });

  it('refuses a replacing fact whose id is not a uuid', () => {
    expect(() =>
      memoryEventSchema.parse({ ...saved, kind: 'forgotten', replacedBy: '42' }),
    ).toThrow(ZodError);
  });

  it('refuses an unknown kind, a text breaking the rules or a missing undone flag', () => {
    expect(() => memoryEventSchema.parse({ ...saved, kind: 'merged' })).toThrow(ZodError);
    expect(() => memoryEventSchema.parse({ ...saved, text: 'a\u202Eb' })).toThrow(ZodError);
    const withoutUndone = Object.fromEntries(
      Object.entries(saved).filter(([key]) => key !== 'undone'),
    );
    expect(() => memoryEventSchema.parse(withoutUndone)).toThrow(ZodError);
    expect(() => memoryEventSchema.parse({ ...saved, factId: '42' })).toThrow(ZodError);
  });
});

describe('messageMemorySchema', () => {
  const forgotten = { ...saved, kind: 'forgotten', text: 'Aime le far breton' };

  it('keeps the events of a reply, in order', () => {
    expect(messageMemorySchema.parse([saved, forgotten])).toEqual([saved, forgotten]);
  });

  it('leaves out an event of a kind this version does not know, the others kept', () => {
    expect(messageMemorySchema.parse([saved, { ...saved, kind: 'merged' }, forgotten])).toEqual([
      saved,
      forgotten,
    ]);
  });

  it('leaves out a damaged event, the others kept', () => {
    expect(messageMemorySchema.parse([{ ...saved, text: '' }, 42, null, forgotten])).toEqual([
      forgotten,
    ]);
  });

  it('reads anything but a list as no event, without rejecting', () => {
    for (const value of [42, 'saved', { kind: 'saved' }, null]) {
      expect(messageMemorySchema.parse(value)).toBeUndefined();
    }
    expect(messageMemorySchema.parse(undefined)).toBeUndefined();
  });
});

describe('memory routes', () => {
  it('lists the facts of GET /memory', () => {
    const manual = { ...fact, origin: 'manual', conversationId: null, conversationTitle: null };
    expect(memoryListResponseSchema.parse({ facts: [fact, manual] })).toEqual({
      facts: [fact, manual],
    });
    expect(memoryListResponseSchema.parse({ facts: [] })).toEqual({ facts: [] });
  });

  it('leaves out a fact it cannot read, of an unknown origin or damaged, the others kept', () => {
    const facts = [{ ...fact, origin: 'guessed' }, fact, { ...fact, text: '' }, 42, null];
    expect(memoryListResponseSchema.parse({ facts })).toEqual({ facts: [fact] });
    expect(() => memoryListResponseSchema.parse({ facts: 'abîmé' })).toThrow(ZodError);
  });

  it('takes the text of a fact to add (POST) or correct (PATCH), with the rules of a fact', () => {
    expect(memoryFactRequestSchema.parse({ text: ' Code en TypeScript ' })).toEqual({
      text: 'Code en TypeScript',
    });
    expect(() => memoryFactRequestSchema.parse({ text: 'a'.repeat(121) })).toThrow(ZodError);
    expect(() => memoryFactRequestSchema.parse({ text: 'a\nb' })).toThrow(ZodError);
    expect(() => memoryFactRequestSchema.parse({})).toThrow(ZodError);
  });

  it('answers an undo with the events it changed, read like those of a reply', () => {
    const forgotten = { ...saved, kind: 'forgotten', undone: true };
    const savedInstead = { ...saved, id: CONVERSATION_ID, text: 'Habite à Lyon', undone: true };
    expect(undoMemoryEventResponseSchema.parse({ events: [forgotten, savedInstead] })).toEqual({
      events: [forgotten, savedInstead],
    });
    expect(
      undoMemoryEventResponseSchema.parse({
        events: [{ ...savedInstead, kind: 'merged' }, forgotten],
      }),
    ).toEqual({ events: [forgotten] });
    expect(() => undoMemoryEventResponseSchema.parse({ events: 'abîmé' })).toThrow(ZodError);
  });
});
