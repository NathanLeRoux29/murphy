import type { Timers } from '../timers.js';

interface Pending {
  /** Settles the wait with the decision, and forgets the action. */
  settle(approved: boolean): void;
}

/**
 * The actions waiting for the owner's decision, across the replies: a reply waits here while the
 * owner answers its card, and the decision route resolves the wait. An action is keyed by its
 * conversation and its id: a decision only counts for an action of that conversation.
 *
 * Every wait settles exactly once, and the action is forgotten then: by the decision, by the abort
 * of the reply, or after `timeoutMs` without a decision (an owner who never answers must not hold
 * the reply and its conversation forever). Only the decision can approve.
 */
export class PendingDecisions {
  readonly #pending = new Map<string, Pending>();

  constructor(
    private readonly timers: Timers,
    private readonly timeoutMs: number,
  ) {}

  /** Resolves with the owner's decision; `false` once `signal` aborts or the delay runs out. */
  wait(conversationId: string, actionId: string, signal: AbortSignal): Promise<boolean> {
    const key = keyOf(conversationId, actionId);
    if (this.#pending.has(key)) throw new Error('Action already pending');
    if (signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const settled = new AbortController();
      const timer = this.timers.setTimeout(() => {
        pending.settle(false);
      }, this.timeoutMs);
      const pending: Pending = {
        settle: (approved) => {
          this.#pending.delete(key);
          this.timers.clearTimeout(timer);
          settled.abort();
          resolve(approved);
        },
      };
      signal.addEventListener(
        'abort',
        () => {
          pending.settle(false);
        },
        { once: true, signal: settled.signal },
      );
      this.#pending.set(key, pending);
    });
  }

  /**
   * Gives the owner's decision to the reply waiting for it; `false`, without any effect, when no
   * reply waits for that action of that conversation (unknown, already decided, or reply over).
   */
  decide(conversationId: string, actionId: string, approved: boolean): boolean {
    const pending = this.#pending.get(keyOf(conversationId, actionId));
    if (pending === undefined) return false;
    pending.settle(approved);
    return true;
  }
}

function keyOf(conversationId: string, actionId: string): string {
  return `${conversationId}/${actionId}`;
}
