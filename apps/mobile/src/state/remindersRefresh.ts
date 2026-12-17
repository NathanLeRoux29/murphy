/**
 * The reminders and the timers may change while a page that shows them stays open: a reply of
 * Murphy's that acted on them ends while the Rappels page or the tools menu is on the screen
 * (#283). The reply says so once it is over (`notifyRemindersChanged`), and the pages that show
 * them read them again (`onRemindersChanged`) — as they already do each time they come on focus.
 */

type Listener = () => void;

const listeners = new Set<Listener>();

/** Says the reminders or the timers may have changed: a reply of Murphy's that touched them ended. */
export function notifyRemindersChanged(): void {
  for (const listener of listeners) listener();
}

/** Listens for the reminders changing, until the returned function is called. */
export function onRemindersChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
