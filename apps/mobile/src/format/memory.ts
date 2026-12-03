import { MAX_MEMORY_FACTS, type MemoryFact, type MemoryOrigin } from '@murphy/shared';

import { displayTitle } from '../state/conversations';
import { phoneCalendarDay, type CalendarDayOf } from './groupByDate';

const ORIGIN_LABELS: Readonly<Record<MemoryOrigin, string>> = Object.freeze({
  said: 'Dit par toi',
  inferred: 'Déduit par Murphy',
  manual: 'Ajouté par toi',
});

/** Where a fact comes from, in words: never told by a color alone. */
export function originLabel(origin: MemoryOrigin): string {
  return ORIGIN_LABELS[origin];
}

const MONTHS_SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
] as const;

const MONTHS_LONG = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
] as const;

/**
 * The date of a fact, in French: « 3 déc. » in the list (`short`), « 3 décembre » in the panel
 * and for screen readers (`long`); « 1er » for the first of the month, and the year when it is not
 * the current one. The day is read in the phone's time zone (`dayOf`, given by the tests).
 */
export function factDate(
  iso: string,
  style: 'short' | 'long',
  now: Date,
  dayOf: CalendarDayOf = phoneCalendarDay,
): string {
  const { year, monthIndex, day } = dayOf(new Date(iso));
  const months = style === 'short' ? MONTHS_SHORT : MONTHS_LONG;
  const date = `${day === 1 ? '1er' : String(day)} ${months[monthIndex] ?? ''}`;
  return year === dayOf(now).year ? date : `${date} ${String(year)}`;
}

/**
 * What screen readers say of a fact of the list: « Habite à Grenoble. Dit par toi, le 3
 * décembre. », the date being that of its current text (`updatedAt`).
 */
export function factAccessibilityLabel(
  fact: MemoryFact,
  now: Date,
  dayOf: CalendarDayOf = phoneCalendarDay,
): string {
  return `${fact.text}. ${originLabel(fact.origin)}, le ${factDate(fact.updatedAt, 'long', now, dayOf)}.`;
}

/** Where a fact was learned: a conversation still there, by hand, or a conversation since deleted. */
export type FactSource =
  | { kind: 'conversation'; conversationId: string; title: string }
  | { kind: 'manual' }
  | { kind: 'deleted' };

/**
 * Where a fact was learned. The server gives no conversation for a fact added by hand or learned
 * in a conversation deleted since: a fact added by hand still says so by its origin.
 */
export function factSource(fact: MemoryFact): FactSource {
  if (fact.conversationId !== null) {
    return {
      kind: 'conversation',
      conversationId: fact.conversationId,
      title: displayTitle({ title: fact.conversationTitle }),
    };
  }
  return fact.origin === 'manual' ? { kind: 'manual' } : { kind: 'deleted' };
}

/** « 23 / 100 »: how full the card is, in Réglages and above the gauge. */
export function fillRatio(count: number): string {
  return `${String(count)} / ${String(MAX_MEMORY_FACTS)}`;
}

/** What Murphy never writes on the card, said on the Mémoire screen. */
export const NEVER_NOTED = 'de mot de passe, de code, de numéro de carte ni de clé';

/** « 23 faits sur 100 »: the gauge's value and the Réglages line, for screen readers. */
export function factsOutOf(count: number): string {
  return `${String(count)} ${count <= 1 ? 'fait' : 'faits'} sur ${String(MAX_MEMORY_FACTS)}`;
}

/** From this many facts on, the Mémoire screen warns that the card is almost full. */
const MEMORY_ALMOST_FULL = 90;

/** How full the card is: the gauge and the warnings follow it. */
export type MemoryFill = 'normal' | 'almostFull' | 'full';

export function memoryFill(count: number): MemoryFill {
  if (count >= MAX_MEMORY_FACTS) return 'full';
  return count >= MEMORY_ALMOST_FULL ? 'almostFull' : 'normal';
}
