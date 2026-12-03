import type { MemoryEvent, MemoryFact } from '@murphy/shared';
import { describe, expect, it, vi } from 'vitest';

import { normalizedRef, ReplyMemory } from './replyMemory.js';

const MESSAGE_ID = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';

function fact(id: string, text: string, createdAt: string, origin: MemoryFact['origin'] = 'said') {
  return {
    id,
    text,
    origin,
    createdAt,
    updatedAt: createdAt,
    conversationId: null,
    conversationTitle: null,
  } satisfies MemoryFact;
}

const OLDEST = fact('id-oldest', 'Habite à Grenoble', '2026-11-01T10:00:00.000Z');
const MIDDLE = fact('id-middle', 'Aime le far breton', '2026-11-02T10:00:00.000Z', 'inferred');
const NEWEST = fact('id-newest', 'A un chat', '2026-11-03T10:00:00.000Z', 'manual');

function memory(facts: MemoryFact[] = [NEWEST, MIDDLE, OLDEST], emit = vi.fn()) {
  return new ReplyMemory({ messageId: MESSAGE_ID, facts, emit });
}

describe('ReplyMemory', () => {
  it('numbers the card from its oldest fact, f1 first, whatever the order it is given in', () => {
    expect(memory().card()).toEqual([
      { ref: 'f1', origin: 'said', text: 'Habite à Grenoble' },
      { ref: 'f2', origin: 'inferred', text: 'Aime le far breton' },
      { ref: 'f3', origin: 'manual', text: 'A un chat' },
    ]);
    expect(memory([OLDEST, NEWEST, MIDDLE]).card()).toEqual(memory().card());
  });

  it('keeps the order of two facts learned at the same instant stable, by identifier', () => {
    const a = fact('id-a', 'Un', '2026-11-01T10:00:00.000Z');
    const b = fact('id-b', 'Deux', '2026-11-01T10:00:00.000Z');
    expect(
      memory([b, a])
        .card()
        .map((entry) => entry.text),
    ).toEqual(['Un', 'Deux']);
  });

  it('gives an empty card for an empty memory', () => {
    expect(memory([]).card()).toEqual([]);
  });

  it('translates a ref into the identifier of its fact, case and spaces ignored', () => {
    const reply = memory();
    expect(reply.factId('f1')).toBe('id-oldest');
    expect(reply.factId(' F3 ')).toBe('id-newest');
  });

  it('knows no other ref: out of range, malformed, or an identifier itself', () => {
    const reply = memory();
    for (const ref of ['f0', 'f4', 'f01', '1', 'fact1', '', 'id-oldest', 'constructor']) {
      expect(reply.factId(ref)).toBeUndefined();
    }
  });

  it('gives a fact saved during the reply the next ref, never one already given', () => {
    const reply = memory();
    expect(reply.refer('id-new')).toBe('f4');
    expect(reply.factId('f4')).toBe('id-new');
    reply.release('f4');
    expect(reply.refer('id-other')).toBe('f5');
  });

  it('forgets a released ref: the fact is no longer on the card', () => {
    const reply = memory();
    reply.release('F2');
    expect(reply.factId('f2')).toBeUndefined();
    expect(reply.factId('f1')).toBe('id-oldest');
  });

  it('keeps the card as the reply started: the instructions do not change during a reply', () => {
    const reply = memory();
    reply.release('f1');
    reply.refer('id-new');
    expect(reply.card()).toHaveLength(3);
  });

  it('passes on each event, in order, with the reply it belongs to', () => {
    const emit = vi.fn();
    const reply = memory([], emit);
    const event: MemoryEvent = {
      id: 'event-1',
      kind: 'saved',
      factId: 'id-new',
      text: 'A un chat',
      undone: false,
    };
    reply.emit(event);
    expect(emit).toHaveBeenCalledExactlyOnceWith(event);
    expect(reply.messageId).toBe(MESSAGE_ID);
  });
});

describe('normalizedRef', () => {
  it('writes a ref as the card does: trimmed, in small letters', () => {
    expect(normalizedRef(' F12 ')).toBe('f12');
    expect(normalizedRef('f1')).toBe('f1');
  });
});
