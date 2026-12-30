import {
  addDays,
  dueLabel,
  formatQuantity,
  listNameKey,
  MAX_RECIPE_QUANTITY,
  PANTRY_PLACES,
  type PantryItem,
  type PantryPlace,
} from '@murphy/shared';

import { phoneClock, shortDate } from './training';

/*
 * The texts of the tab Placard of the Cuisine page (#619), as the mockup writes them
 * (`docs/superpowers/specs/maquettes/2026-12-30-frigo-placard.html`, part 1). The days are
 * `YYYY-MM-DD`, read part by part. The names come from the owner, from a list he checked, or from
 * a card he confirmed: shown as plain text only.
 */

/** A quantity of the stock: « 6 », « 200 g », « 1,5 l »; nothing without one. */
export function pantryQuantityLabel({
  quantity,
  unit,
}: Pick<PantryItem, 'quantity' | 'unit'>): string {
  if (quantity === null) return '';
  return unit === null ? formatQuantity(quantity) : `${formatQuantity(quantity)} ${unit}`;
}

/** How a pill of a date stands: past (red), today or tomorrow (yellow), later (grey). */
export type PantryDueTone = 'past' | 'soon' | 'later';

/** The pill of a date (`dueLabel`) and its colour; `null` without a date. */
export function pantryDue(
  expiresOn: string | null,
  today: string,
): { label: string; tone: PantryDueTone } | null {
  if (expiresOn === null) return null;
  const label = dueLabel(expiresOn, today);
  const tone: PantryDueTone =
    expiresOn < today ? 'past' : expiresOn <= addDays(today, 1) ? 'soon' : 'later';
  return { label, tone };
}

/** The products by their date, the nearest first, those without one last; then by name. */
function byDateThenName(a: PantryItem, b: PantryItem): number {
  if (a.expiresOn !== b.expiresOn) {
    if (a.expiresOn === null) return 1;
    if (b.expiresOn === null) return -1;
    return a.expiresOn < b.expiresOn ? -1 : 1;
  }
  return a.name.localeCompare(b.name, 'fr');
}

/** A name as the search compares it: lowercase, without accents, « œ » read « oe ». */
function searchKey(text: string): string {
  return listNameKey(text.replace(/œ/giu, 'oe').replace(/æ/giu, 'ae'));
}

/**
 * The sections of the tab: Frigo, Congélateur, Placard, in this order, each with its products,
 * those with a date first, the nearest first, then by name. Only the products whose name holds
 * `query` (without case nor accents); an empty place is not shown.
 */
export function pantrySections(
  items: readonly PantryItem[],
  query: string,
): { place: PantryPlace; items: PantryItem[] }[] {
  const wanted = searchKey(query);
  const shown = items.filter((item) => wanted === '' || searchKey(item.name).includes(wanted));
  return PANTRY_PLACES.map((place) => ({
    place,
    items: shown.filter((item) => item.place === place).sort(byDateThenName),
  })).filter((section) => section.items.length > 0);
}

/** What a screen reader says of a row: « Courgettes, 2, demain ». */
export function pantryRowLabel(item: PantryItem, today: string): string {
  const quantity = pantryQuantityLabel(item);
  const due = pantryDue(item.expiresOn, today);
  return [item.name, quantity, due?.label ?? ''].filter((part) => part !== '').join(', ');
}

/** When the copy of the stock was kept, on the phone: « placard gardé mer. 30 à 19:02 ». */
export function keptPantryLabel(savedAt: string): string {
  const { today, time } = phoneClock(new Date(savedAt));
  return `placard gardé ${shortDate(today)} à ${time}`;
}

/**
 * A quantity typed in the field: `null` when it is empty, `undefined` when it is no positive
 * number (« 0 », « deux »), up to `MAX_RECIPE_QUANTITY`; a comma or a point for the decimals.
 */
export function parsePantryQuantity(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  if (!/^\d+(?:[.,]\d+)?$/u.test(trimmed)) return undefined;
  const quantity = Number(trimmed.replace(',', '.'));
  return quantity > 0 && quantity <= MAX_RECIPE_QUANTITY ? quantity : undefined;
}

/**
 * The quantity after − or + (`step`, 1 or −1): 1 for a product without one; 0 or less is 0, the
 * product finished. To the thousandth, as the stock counts.
 */
export function steppedQuantity(quantity: number | null, step: number): number {
  if (quantity === null) return Math.max(step, 0);
  const next = Math.round((quantity + step) * 1000) / 1000;
  return next > 0 ? next : 0;
}

/** The dates « Ajouter au placard » proposes: tomorrow, in 3 days, in a week. */
export function pantryDueChoices(today: string): { label: string; day: string }[] {
  return [
    { label: 'Demain', day: addDays(today, 1) },
    { label: 'Dans 3 j', day: addDays(today, 3) },
    { label: 'Dans 1 sem.', day: addDays(today, 7) },
  ];
}
