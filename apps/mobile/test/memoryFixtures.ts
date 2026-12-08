import type { MemoryFact } from '@murphy/shared';

/** The conversation the first fact was learned in. */
export const FACT_CONVERSATION_ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';

/** A fact's id, valid and unique for `n` from 0 to 0xffffffffffff. */
export function factId(n: number): string {
  return `3f1c2b4a-5d6e-4f70-8a9b-${n.toString(16).padStart(12, '0')}`;
}

/** A made-up fact: never about a real person (public repo). The instant sits in the middle of
 * the UTC morning, so the 3rd of December stays the 3rd of December in every time zone the
 * tests run in (UTC, America/New_York, Pacific/Kiritimati). */
export function memoryFact(n: number, overrides: Partial<MemoryFact> = {}): MemoryFact {
  return {
    id: factId(n),
    text: `Fait numéro ${String(n)}`,
    origin: 'said',
    createdAt: '2026-12-03T08:00:00.000Z',
    updatedAt: '2026-12-03T08:00:00.000Z',
    conversationId: FACT_CONVERSATION_ID,
    conversationTitle: 'Marchés du samedi',
    ...overrides,
  };
}

/** A card of `count` facts, the most recent first, as `GET /memory` gives it. */
export function memoryCard(count: number): MemoryFact[] {
  return Array.from({ length: count }, (_, n) => memoryFact(n));
}
