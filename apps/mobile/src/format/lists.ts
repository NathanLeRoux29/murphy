import { AISLE_LABELS, type ListToolResult } from '@murphy/shared';

/**
 * The French labels of the lists' counts, as the mockup writes them: « 4 à faire » on a row of
 * the Lists screen and in the tools menu, « tout est fait » when only checked items are left,
 * « vide » for an empty list — the counts of the server (`todoCount`, `itemCount`) tell them
 * apart, where « tout est fait » would lie about a list that holds nothing yet.
 */

/** How many items are still to do, in the tools menu as on the Lists screen. */
export function todoCountLabel(count: number): string {
  return `${String(count)} à faire`;
}

/** The label of a list's row: what remains to do there, or that it is done, or empty. */
export function listCountLabel(todoCount: number, itemCount: number): string {
  if (itemCount === 0) return 'vide';
  if (todoCount === 0) return 'tout est fait';
  return todoCountLabel(todoCount);
}

/**
 * What the action is called on the small card of an action of Murphy on a list (maquette de
 * l'étape 6, section 3), after the name of the list: its key line reads « Courses · ajouté », its
 * value line the items touched, « Lait, 6 œufs ». The name and the texts come from anywhere:
 * shown as plain text, never as markup nor as instructions.
 */
const CARD_VERBS: Readonly<Record<ListToolResult['action'], string>> = {
  created: 'créée',
  renamed: 'renommée',
  added: 'ajouté',
  checked: 'coché',
  unchecked: 'décoché',
  removed_item: 'retiré',
};

/** The key line of the card: the list, then what Murphy did to it. */
export function listCardKey(card: ListToolResult): string {
  return `${card.list.name} · ${CARD_VERBS[card.action]}`;
}

/** The value line of the card: the items touched, one after the other; nothing for the others. */
export function listCardValue(card: ListToolResult): string | undefined {
  if (!('items' in card)) return undefined;
  return card.items.map(({ text }) => text).join(', ');
}

/**
 * The items an addition put with an aisle (#602): one line each, its aisle first — « Crèmerie ·
 * Lait » — as the mockup of the week shows the card; `null` when no item has one, the value line
 * then says them all.
 */
export function listCardAisles(
  card: ListToolResult,
): { aisle: string | null; text: string }[] | null {
  if (!('items' in card) || !card.items.some((item) => item.aisle !== undefined)) return null;
  return card.items.map(({ text, aisle }) => ({
    aisle: aisle === undefined ? null : AISLE_LABELS[aisle],
    text,
  }));
}
