/**
 * The lists may change while a page that shows them stays open: a reply of Murphy's that acted on
 * them ends while the tools menu or a Lists screen is on the screen. The reply says so once it is
 * complete (`notifyListsChanged`), and the pages that show the lists read them again
 * (`onListsChanged`) — as they already do each time they come on focus.
 */

type Listener = () => void;

const listeners = new Set<Listener>();

/** Says the lists may have changed: a reply of Murphy's that touched them just ended. */
export function notifyListsChanged(): void {
  for (const listener of listeners) listener();
}

/**
 * Listens for the lists changing, until the returned function is called. For the pages that show
 * the lists and must follow them while they stay open.
 */
export function onListsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
