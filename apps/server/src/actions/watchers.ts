import type { Action } from '@murphy/shared';

type Send = (action: Action) => void;

/**
 * The replies still streaming, each with the way to its stream: a decision the owner takes on the
 * action of a reply before its end goes into the reply's stream too (`action-decided`). Once the
 * reply is over, only the answer of the decision route tells it.
 */
export class ActionWatchers {
  readonly #watchers = new Map<string, Send>();

  /**
   * The reply `messageId` streams: the decisions on its action go to `send`, until the function
   * returned is called. A newer watch of the same reply (a retry) replaces this one.
   */
  watch(messageId: string, send: Send): () => void {
    this.#watchers.set(messageId, send);
    return () => {
      if (this.#watchers.get(messageId) === send) this.#watchers.delete(messageId);
    };
  }

  /** An action as a decision just left it: passed on to its reply's stream, if it still streams. */
  decided(messageId: string, action: Action): void {
    try {
      this.#watchers.get(messageId)?.(action);
    } catch {
      // The stream is broken: nothing listens any more. The decision stands.
    }
  }
}
