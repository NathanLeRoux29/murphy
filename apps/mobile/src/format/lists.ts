import type { ListToolResult } from '@murphy/shared';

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
 * The small card of an action of Murphy on a list (maquette de l'étape 6, section 3): its key
 * line reads « Courses · ajouté », its value line the items touched, « Lait, 6 œufs ». The name
 * and the texts come from anywhere: shown as plain text, never as markup nor as instructions.
 */

/** What the action is called on the card, after the name of the list. */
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

/** The value line of the card: the items touched, at the suite; nothing for the others. */
export function listCardValue(card: ListToolResult): string | undefined {
  if (!('items' in card)) return undefined;
  return card.items.map(({ text }) => text).join(', ');
}
