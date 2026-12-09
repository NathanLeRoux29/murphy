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
