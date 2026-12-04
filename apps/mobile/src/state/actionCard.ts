import type { Action, ActionArgs } from '@murphy/shared';

import { actionApi } from '../api';
import type { ActionClient } from '../api/actions';
import { failureMessage, failureOf } from '../api/errors';
import { useMessageStore, type MessageStore } from './messages';

/** How a decision or an edit sent from the card ended: the card shows the failure's message. */
export type ActionOutcome = { ok: true } | { ok: false; message: string };

/**
 * What the card of an action does: each change waits for the server, then the card shows the
 * action it gave back, or why it failed.
 */
export interface ActionCardHandlers {
  /** Carries the action out on its saved arguments; « Réessayer » after a failure too. */
  confirm(id: string): Promise<ActionOutcome>;
  cancel(id: string): Promise<ActionOutcome>;
  /** New arguments for a `pending` action: the server rebuilds its card, still `pending`. */
  edit(id: string, args: ActionArgs): Promise<ActionOutcome>;
}

/** What the handlers change in the message store. */
export type ActionCardStore = Pick<
  ReturnType<MessageStore['getState']>,
  'applyAction' | 'refreshActions'
>;

export function createActionCardHandlers(
  client: ActionClient,
  store: () => ActionCardStore,
): ActionCardHandlers {
  /**
   * Sends a change, then shows the action the server gave back. A refusal keeps the server's own
   * message, which is clear; after a 409 (decided elsewhere, already running…) or a 404, the card
   * reads where the action stands. Anything but an `ApiError` is `offline`, without any detail.
   */
  async function attempt(change: () => Promise<Action>): Promise<ActionOutcome> {
    try {
      store().applyAction(await change());
      return { ok: true };
    } catch (error) {
      const failure = failureOf(error);
      if (failure.kind === 'server' && (failure.status === 409 || failure.status === 404)) {
        await store().refreshActions();
      }
      return { ok: false, message: failureMessage(failure) };
    }
  }

  return {
    confirm: (id) => attempt(() => client.decideAction(id, 'confirm')),
    cancel: (id) => attempt(() => client.decideAction(id, 'cancel')),
    edit: (id, args) => attempt(() => client.editAction(id, args)),
  };
}

/** The app's: the action client, and the store of the open conversation. */
export const actionCardHandlers = createActionCardHandlers(actionApi, () =>
  useMessageStore.getState(),
);
