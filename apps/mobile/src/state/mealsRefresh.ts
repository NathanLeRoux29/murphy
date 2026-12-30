/**
 * The week of meals may change outside the tab Semaine: a reply of Murphy's that changed a slot
 * (`meals set` / `clear`), or a card « Remplir la semaine » confirmed. The reply, or the card, says
 * so once it is over (`notifyMealsChanged`), and what follows the week listens (`onMealsChanged`):
 * the notifications of the Cuisine (#602) align on it again.
 */

type Listener = () => void;

const listeners = new Set<Listener>();

/** Says the week of meals may have changed: a reply or a card of Murphy's just changed it. */
export function notifyMealsChanged(): void {
  for (const listener of listeners) listener();
}

/** Listens for the week of meals changing, until the returned function is called. */
export function onMealsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
