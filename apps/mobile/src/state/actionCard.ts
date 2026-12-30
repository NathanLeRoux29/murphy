import type { Action, ActionArgs, ActionState } from '@murphy/shared';

import { actionApi } from '../api';
import type { ActionClient } from '../api/actions';
import { failureMessage, failureOf } from '../api/errors';
import { isServiceTool } from '../format/mcp';
import { syncTrainingReview } from '../reminders/app';
import { notifyListsChanged } from './listsRefresh';
import { notifyMealsChanged } from './mealsRefresh';
import { useMessageStore, type ActionDecision, type MessageStore } from './messages';

/**
 * How a decision or an edit sent from the card ended: the card shows the failure's message while
 * the action stands where it was read once the failure came (`state`), and no longer once it
 * changes. `readLater`: the action is read again at the end of the reply under way; the message
 * is about the state that read gives. `status`: the HTTP status of a refusal the server sent,
 * for a panel that says a breakdown in its own words.
 */
export type ActionOutcome =
  | { ok: true }
  | {
      ok: false;
      message: string;
      state?: ActionState | undefined;
      readLater?: true;
      status?: number | undefined;
    };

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
  /** Rereads the service of a `failed` action whose target changed elsewhere: « Revoir ». */
  review(id: string): Promise<ActionOutcome>;
}

/** What the handlers change in the message store. */
export type ActionCardStore = Pick<
  ReturnType<MessageStore['getState']>,
  | 'applyAction'
  | 'shownAction'
  | 'refreshActions'
  | 'startSending'
  | 'endSending'
  | 'conversationId'
  | 'startTurn'
  | 'startTurnAfterReply'
  | 'confirmedDuringReply'
>;

export function createActionCardHandlers(
  client: ActionClient,
  store: () => ActionCardStore,
): ActionCardHandlers {
  /**
   * A card of a tool of a service decided, done or failed (#499): Murphy goes on in the
   * conversation of the card, the one open, with what the service answered — once the reply in
   * progress, if any, ends.
   */
  function toldByMurphy(action: Action): void {
    if (!isServiceTool(action.tool)) return;
    if (action.state !== 'done' && action.state !== 'failed') return;
    const { conversationId } = store();
    if (conversationId) {
      store().startTurnAfterReply(conversationId, {
        reason: 'action-decided',
        actionId: action.id,
      });
    }
  }

  /** What follows an action carried out by the owner's decision, `done`. */
  function carriedOut(action: Action): void {
    if (action.state !== 'done') return;
    toldByMurphy(action);
    // Carried out: a read at the reply's end has nothing left to do for it.
    store().confirmedDuringReply.take(action.id);
    // A list deleted (#277): the pages that show the lists read them again.
    if (action.tool === 'lists_delete') notifyListsChanged();
    // A program created (#357): the review of its week is scheduled now, not at the next start.
    if (action.proposal.training?.kind === 'program') void syncTrainingReview();
    // A week of meals filled (#602): the notifications of the Cuisine align on it.
    if (action.proposal.meal !== undefined) notifyMealsChanged();
    // A week validated (#337): Murphy proposes its sessions in the agenda, in the conversation of
    // its card, the one open.
    const { conversationId } = store();
    if (action.proposal.training?.kind === 'week' && conversationId) {
      void store().startTurn(conversationId, { reason: 'week-validated', actionId: action.id });
    }
  }

  /**
   * The read waited for by a confirmation that failed during a reply is done: what follows the
   * action, if it went through, is done once — not again for a second confirmation that waited
   * too, nor for one already carried out since.
   */
  function readAfterReply(id: string): void {
    if (!store().confirmedDuringReply.take(id)) return;
    const shown = store().shownAction(id);
    if (shown !== undefined) carriedOut(shown);
  }

  /**
   * Sends a change, then shows the action the server gave back. A refusal keeps the server's own
   * message, which is clear. After any failure but a 400 (which changed nothing: a secret,
   * arguments refused), the card reads where the action stands: a 409 (decided elsewhere, already
   * running…), a 404, and a failure whose end is unknown (unreachable, too slow, unreadable), the
   * decision having perhaps gone through. Read again done or cancelled, the action ended there:
   * no failure is told. During a reply, that read waits for its end (`readLater`). Anything but an `ApiError` is `offline`, without any detail.
   * A `confirming` change read again done went through, its answer lost: what follows it is done
   * all the same (#342, #364), at the reply's end when the read waits for it — once (#371).
   */
  async function attempt(
    id: string,
    change: () => Promise<Action>,
    confirming = false,
  ): Promise<ActionOutcome> {
    try {
      const action = await change();
      store().applyAction(action);
      carriedOut(action);
      // A card of a service that failed is told too: never retried, Murphy says why (#499).
      if (confirming && action.state === 'failed') toldByMurphy(action);
      return { ok: true };
    } catch (error) {
      const failure = failureOf(error);
      const message = failureMessage(failure);
      const status = failure.kind === 'server' ? failure.status : undefined;
      if (failure.kind !== 'server' || failure.status !== 400) {
        // Marked before the read: its end may come before this function goes on.
        if (confirming) store().confirmedDuringReply.mark(id);
        const refresh = await store().refreshActions(
          confirming
            ? () => {
                readAfterReply(id);
              }
            : undefined,
        );
        if (refresh === 'later') {
          return { ok: false, message, readLater: true, ...(status !== undefined && { status }) };
        }
        if (refresh === 'failed') {
          // The read failed: whether it went through stays unknown. The mark stays, so a later
          // read that succeeds does what follows, once (#371).
          return { ok: false, message, ...(status !== undefined && { status }) };
        }
        // Read now: whether it went through is known below.
        store().confirmedDuringReply.take(id);
      }
      const shown = store().shownAction(id);
      const state = shown?.state;
      if (confirming && shown !== undefined) carriedOut(shown);
      if (state === 'done' || state === 'cancelled') return { ok: true };
      return {
        ok: false,
        message,
        ...(state === undefined ? {} : { state }),
        ...(status !== undefined && { status }),
      };
    }
  }

  /**
   * One decision at a time per action, marked in the store before the request: the card shows it
   * under way wherever it is drawn (a recycled cell, a reply read again), and a second press, even
   * in the same frame, sends nothing. The mark goes once the card shows where the action stands.
   */
  async function decide(id: string, decision: ActionDecision): Promise<ActionOutcome> {
    if (!store().startSending(id, decision)) return { ok: true };
    try {
      return await attempt(id, () => client.decideAction(id, decision), decision === 'confirm');
    } finally {
      store().endSending(id);
    }
  }

  return {
    confirm: (id) => decide(id, 'confirm'),
    cancel: (id) => decide(id, 'cancel'),
    edit: (id, args) => attempt(id, () => client.editAction(id, args)),
    review: (id) => decide(id, 'review'),
  };
}

/** The app's: the action client, and the store of the open conversation. */
export const actionCardHandlers = createActionCardHandlers(actionApi, () =>
  useMessageStore.getState(),
);
