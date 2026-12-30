import {
  addDays,
  AISLE_LABELS,
  AISLES,
  formatQuantity,
  listNameKey,
  NO_AISLE_LABEL,
  SHOPPING_LIST_NAME,
  type Aisle,
} from '@murphy/shared';

import { dayInSentence } from './meals';
import { phoneClock, shortDate } from './training';

/*
 * The texts of the shopping of the week (#601, mockup section 3): the screen « Faire les courses »
 * and the list « Courses », shown by aisle. The names of the ingredients and the items come from
 * recipes or from the owner: shown as plain text only.
 */

/**
 * Whether a list is the list « Courses », the only one shown by aisle: its name, whatever its case
 * or accents (`listNameKey`), and nothing more (« Courses de Noël » is another list).
 */
export function isShoppingList(name: string): boolean {
  return listNameKey(name) === listNameKey(SHOPPING_LIST_NAME);
}

/** A group of items of one aisle, `null` for those without one. */
export interface AisleGroup<T> {
  aisle: Aisle | null;
  label: string;
  items: T[];
}

/**
 * Items grouped by aisle, in the order of a shop (`AISLES`), those without one last (« Sans
 * rayon »); each group keeps the items' own order, and an aisle without an item has no group.
 */
export function aisleGroups<T extends { aisle: Aisle | null }>(
  items: readonly T[],
): AisleGroup<T>[] {
  const groups: AisleGroup<T>[] = [...AISLES, null].map((aisle) => ({
    aisle,
    label: aisle === null ? NO_AISLE_LABEL : AISLE_LABELS[aisle],
    items: items.filter((item) => item.aisle === aisle),
  }));
  return groups.filter((group) => group.items.length > 0);
}

/** The quantity of an ingredient to buy, as it is written in bold: « 3 », « 120 g »; `null` without. */
export function shoppingAmount(need: {
  quantity: number | null;
  unit: string | null;
}): string | null {
  if (need.quantity === null) return null;
  return [formatQuantity(need.quantity), need.unit ?? ''].filter((part) => part !== '').join(' ');
}

/**
 * The head of the screen « Faire les courses »: the recipe meals counted and the days they are
 * taken from, `from` to the end of the week of `start` — « 5 repas, du mardi 29 au dimanche 3 ».
 */
export function shoppingHeadLabel(meals: number, from: string, start: string): string {
  const end = addDays(start, 6);
  const days =
    from >= end ? dayInSentence(end) : `du ${dayInSentence(from)} au ${dayInSentence(end)}`;
  return `${String(meals)} repas, ${days}`;
}

/** The button of the screen: « Ajouter 6 éléments aux courses ». */
export function shoppingAddLabel(count: number): string {
  return `Ajouter ${String(count)} ${count > 1 ? 'éléments' : 'élément'} aux courses`;
}

/**
 * What the screen says once the list « Courses » took the ingredients: « 6 ajoutés, 1 mis à
 * jour », or that each was already there as it is.
 */
export function shoppingAddedLabel(added: number, updated: number): string {
  const parts = [
    ...(added > 0 ? [`${String(added)} ${added > 1 ? 'ajoutés' : 'ajouté'}`] : []),
    ...(updated > 0 ? [`${String(updated)} mis à jour`] : []),
  ];
  return parts.length === 0 ? 'Déjà dans la liste' : parts.join(', ');
}

/** When the copy of the list « Courses » was kept, on the phone: « liste gardée mer. 30 à 19:02 ». */
export function keptListLabel(savedAt: string): string {
  const { today, time } = phoneClock(new Date(savedAt));
  return `liste gardée ${shortDate(today)} à ${time}`;
}
