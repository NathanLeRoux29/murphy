import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { actionSchema, MAX_ACTIONS_PER_REPLY, type ActionProposal } from '@murphy/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NOT_RETRIED } from '../mcp/serviceTools.js';
import { ActionError, shownAction, type ActionRefusal } from './actions';
import { createDb, type Db } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

const PROPOSAL: ActionProposal = {
  title: 'Noter « lait »',
  detail: 'Ajouter « lait » à la liste.',
};
const ARGS = { item: 'lait' };
const EDIT_RACED = 'Cette action a changé pendant la lecture du service. Réessaie.';

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

/** The action error `fn` throws; any other error is thrown again. */
function caught(fn: () => unknown): ActionError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ActionError) return error;
    throw error;
  }
  throw new Error('Not refused.');
}

function refusal(fn: () => unknown): ActionRefusal {
  return caught(fn).reason;
}

describe('ActionStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    db = createDb(':memory:', { migrationsFolder, now: () => (clock += 10), newId: makeIds() });
  });
  afterEach(() => {
    db.close();
  });

  /** A conversation with one message of the owner and one reply of Murphy. */
  function seedReply() {
    const conversation = db.conversations.create();
    const user = db.messages.append({
      conversationId: conversation.id,
      role: 'user',
      content: 'Note le lait.',
      status: 'complete',
    });
    const reply = db.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      content: 'Je te le propose.',
      status: 'complete',
    });
    return { conversationId: conversation.id, userId: user.id, messageId: reply.id };
  }

  function propose(messageId: string) {
    return db.actions.propose({ messageId, tool: 'shopping', args: ARGS, proposal: PROPOSAL });
  }

  describe('propose', () => {
    it('saves a pending action with the reply, its arguments and its card', () => {
      const { conversationId, messageId } = seedReply();
      const action = propose(messageId);
      expect(action).toEqual({
        id: action.id,
        tool: 'shopping',
        state: 'pending',
        proposal: PROPOSAL,
        args: ARGS,
        messageId,
        conversationId,
        updatedAt: expect.any(Number) as unknown,
      });
      expect(actionSchema.parse(action)).toBeDefined();
      expect(db.actions.get(action.id)).toEqual(action);
    });

    it('keeps up to five actions for the same reply, in the order proposed', () => {
      const { conversationId, messageId } = seedReply();
      const ids = Array.from({ length: MAX_ACTIONS_PER_REPLY }, () => propose(messageId).id);
      expect(
        db.actions
          .byMessage(conversationId)
          .get(messageId)
          ?.map(({ id }) => id),
      ).toEqual(ids);
    });

    it('refuses a sixth action for the same reply, retries included', () => {
      const { conversationId, messageId } = seedReply();
      for (let index = 0; index < MAX_ACTIONS_PER_REPLY; index += 1) propose(messageId);
      expect(refusal(() => propose(messageId))).toBe('too_many');
      expect(db.actions.byMessage(conversationId).get(messageId)).toHaveLength(
        MAX_ACTIONS_PER_REPLY,
      );
    });

    it('refuses a message of the owner, or one that is gone', () => {
      const { userId } = seedReply();
      expect(refusal(() => propose(userId))).toBe('message_not_found');
      expect(refusal(() => propose(UNKNOWN_ID))).toBe('message_not_found');
    });
  });

  describe('edit', () => {
    it('refuses an edit raced by a change made while the service was read', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      const readAt = action.updatedAt;
      // What another edit wrote while the first request was waiting for its service.
      db.actions.edit(action.id, { args: { item: 'beurre' }, proposal: PROPOSAL });
      const error = caught(() =>
        db.actions.edit(action.id, { args: ARGS, proposal: PROPOSAL, readAt }),
      );
      expect(error.reason).toBe('conflict');
      expect(error.message).toBe(EDIT_RACED);
      expect(db.actions.get(action.id)?.args).toEqual({ item: 'beurre' });
    });

    it('accepts an edit whose action is still what was read', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      expect(
        db.actions.edit(action.id, {
          args: { item: 'beurre' },
          proposal: PROPOSAL,
          readAt: action.updatedAt,
        }).args,
      ).toEqual({ item: 'beurre' });
    });

    it('moves the version strictly ahead at every change, even within the same millisecond', () => {
      // A clock frozen on the same millisecond: two changes of the same action must not share
      // one version, or a raced edit would win over the change it read before.
      const frozen = createDb(':memory:', {
        migrationsFolder,
        now: () => 1_000,
        newId: makeIds(),
      });
      try {
        const conversation = frozen.conversations.create();
        const user = frozen.messages.append({
          conversationId: conversation.id,
          role: 'user',
          content: 'Note le lait.',
          status: 'complete',
        });
        const reply = frozen.messages.append({
          conversationId: conversation.id,
          role: 'assistant',
          content: 'Je te le propose.',
          status: 'complete',
        });
        const action = frozen.actions.propose({
          messageId: reply.id,
          tool: 'shopping',
          args: ARGS,
          proposal: PROPOSAL,
        });
        expect(action.updatedAt).toBe(1_000);
        const first = frozen.actions.edit(action.id, { args: { item: 'a' }, proposal: PROPOSAL });
        const second = frozen.actions.edit(action.id, { args: { item: 'b' }, proposal: PROPOSAL });
        expect(first.updatedAt).toBeGreaterThan(action.updatedAt);
        expect(second.updatedAt).toBeGreaterThan(first.updatedAt);
        // The version the first edit read no longer matches: the second refuses it.
        const error = caught(() =>
          frozen.actions.edit(action.id, {
            args: ARGS,
            proposal: PROPOSAL,
            readAt: first.updatedAt,
          }),
        );
        expect(error.reason).toBe('conflict');
        expect(error.message).toBe(EDIT_RACED);
        expect(user.id).not.toBe('');
      } finally {
        frozen.close();
      }
    });

    it('replaces the arguments and the card of a pending action, its state kept', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      const proposal = { title: 'Noter « beurre »', detail: 'Ajouter « beurre ».' };
      const edited = db.actions.edit(action.id, { args: { item: 'beurre' }, proposal });
      expect(edited).toEqual({
        ...action,
        args: { item: 'beurre' },
        proposal,
        updatedAt: expect.any(Number) as unknown,
      });
      expect(db.actions.get(action.id)).toEqual(edited);
    });

    it('refuses to edit a failed action: its result is not confirmed, the key stays the same', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      bring(action.id, 'failed');
      const error = caught(() =>
        db.actions.edit(action.id, { args: { item: 'beurre' }, proposal: PROPOSAL }),
      );
      expect(error.reason).toBe('conflict');
      expect(error.message).toBe(
        "Le résultat de cette action n'est pas confirmé : annule-la, puis redemande-la si besoin.",
      );
      expect(db.actions.get(action.id)).toMatchObject({ state: 'failed', args: ARGS });
    });

    it.each(['running', 'done', 'cancelled'] as const)(
      'refuses to edit a %s action, changing nothing',
      (state) => {
        const { messageId } = seedReply();
        const action = propose(messageId);
        bring(action.id, state);
        const error = caught(() =>
          db.actions.edit(action.id, { args: { item: 'beurre' }, proposal: PROPOSAL }),
        );
        expect(error.reason).toBe('conflict');
        expect(error.message).toBe(CONFLICTS[state]);
        expect(db.actions.get(action.id)?.args).toEqual(ARGS);
      },
    );

    it('refuses an unknown action', () => {
      expect(refusal(() => db.actions.edit(UNKNOWN_ID, { args: {}, proposal: PROPOSAL }))).toBe(
        'not_found',
      );
    });
  });

  const CONFLICTS = {
    running: 'Cette action est déjà en cours.',
    done: 'Cette action est déjà faite.',
    cancelled: 'Cette action est annulée.',
  } as const;

  /** Takes a pending action to `state` through the transitions the routes use. */
  function bring(id: string, state: 'running' | 'done' | 'failed' | 'cancelled'): void {
    if (state === 'cancelled') {
      db.actions.cancel(id);
      return;
    }
    db.actions.start(id);
    if (state === 'done') db.actions.finish(id, { state: 'done' });
    if (state === 'failed') db.actions.finish(id, { state: 'failed' });
  }

  describe('the decisions', () => {
    it('starts a pending action: running, once only', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      expect(db.actions.start(action.id)).toEqual({
        ...action,
        state: 'running',
        updatedAt: expect.any(Number) as unknown,
      });
      const error = caught(() => db.actions.start(action.id));
      expect(error.reason).toBe('conflict');
      expect(error.message).toBe(CONFLICTS.running);
    });

    it('finishes a running action done, with its result', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      const result = { label: 'Lait noté', url: 'https://exemple.test/liste' };
      expect(db.actions.finish(action.id, { state: 'done', result })).toEqual({
        ...action,
        state: 'done',
        result,
        updatedAt: expect.any(Number) as unknown,
      });
      expect(refusal(() => db.actions.start(action.id))).toBe('conflict');
      expect(refusal(() => db.actions.cancel(action.id))).toBe('conflict');
    });

    it('finishes a running action failed, which can be started again or cancelled', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      expect(db.actions.finish(action.id, { state: 'failed' })?.state).toBe('failed');
      expect(db.actions.start(action.id).state).toBe('running');
      db.actions.finish(action.id, { state: 'failed' });
      expect(db.actions.cancel(action.id).state).toBe('cancelled');
    });

    it('records the reason of a failure with it, and clears it at the next attempt', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      expect(db.actions.finish(action.id, { state: 'failed', failure: 'changed' })).toEqual({
        ...action,
        state: 'failed',
        failure: 'changed',
        updatedAt: expect.any(Number) as unknown,
      });
      // A new attempt reads none, and leaves none when it fails without a reason.
      expect(db.actions.start(action.id)).toEqual({
        ...action,
        state: 'running',
        updatedAt: expect.any(Number) as unknown,
      });
      expect(db.actions.finish(action.id, { state: 'failed' })).toEqual({
        ...action,
        state: 'failed',
        updatedAt: expect.any(Number) as unknown,
      });
    });

    it('records the flag of an action half done, and clears it at the next attempt or the cancel', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      const finished = db.actions.finish(action.id, {
        state: 'failed',
        failure: 'outage',
        halfDone: true,
      });
      expect(finished).toEqual({
        ...action,
        state: 'failed',
        failure: 'outage',
        halfDone: true,
        updatedAt: expect.any(Number) as unknown,
      });
      // A new attempt keeps the flag: the cut an earlier attempt made is still in place, nothing
      // undoes it. A retry that fails before the cut, without a flag of its own, keeps it too.
      expect(db.actions.start(action.id)).toEqual({
        ...action,
        state: 'running',
        halfDone: true,
        updatedAt: expect.any(Number) as unknown,
      });
      expect(db.actions.finish(action.id, { state: 'failed', failure: 'outage' })).toMatchObject({
        halfDone: true,
      });
      db.actions.finish(action.id, { state: 'failed', failure: 'outage', halfDone: true });
      expect(db.actions.cancel(action.id)).toEqual({
        ...action,
        state: 'cancelled',
        updatedAt: expect.any(Number) as unknown,
      });
    });

    it('the flag stands only on a failed action, and goes when it is done', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      db.actions.finish(action.id, { state: 'failed', failure: 'outage', halfDone: true });
      db.actions.start(action.id);
      // Carried out at last: nothing is half done any more, and the app reads none of it.
      expect(db.actions.finish(action.id, { state: 'done', result: { label: 'Fait' } })).toEqual({
        ...action,
        state: 'done',
        result: { label: 'Fait' },
        updatedAt: expect.any(Number) as unknown,
      });
    });

    it('a review turned gone leaves nothing half done behind', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      // A failure carrying both the reason `changed` and the flag never happens today; the store
      // still refuses to keep a flag on an action the owner can no longer retry.
      db.actions.finish(action.id, { state: 'failed', failure: 'changed', halfDone: true });
      const gone = db.actions.markGone(action.id);
      expect(gone).toEqual({
        ...action,
        state: 'failed',
        failure: 'gone',
        updatedAt: expect.any(Number) as unknown,
      });
    });

    it('finishes only a running action: anything else is left as it is', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      expect(db.actions.finish(action.id, { state: 'done' })).toBeUndefined();
      expect(db.actions.get(action.id)?.state).toBe('pending');
      expect(db.actions.finish(UNKNOWN_ID, { state: 'failed' })).toBeUndefined();
    });

    it('cancels a pending action, once only', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      expect(db.actions.cancel(action.id).state).toBe('cancelled');
      const error = caught(() => db.actions.cancel(action.id));
      expect(error.message).toBe(CONFLICTS.cancelled);
      expect(refusal(() => db.actions.start(action.id))).toBe('conflict');
    });

    it('cancels a failed action without its reason: nothing of the failed attempt is left', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      db.actions.finish(action.id, { state: 'failed', failure: 'changed' });
      expect(db.actions.cancel(action.id)).toEqual({
        ...action,
        state: 'cancelled',
        updatedAt: expect.any(Number) as unknown,
      });
    });

    it('keeps why a service refused an action for good, which may then only be cancelled', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      const refused = db.actions.finish(action.id, {
        state: 'failed',
        failure: 'refused',
        refusal: 'sending_limit',
      });
      expect(refused).toEqual({
        ...action,
        state: 'failed',
        failure: 'refused',
        refusal: 'sending_limit',
        updatedAt: expect.any(Number) as unknown,
      });
      if (refused === undefined) throw new Error('Not finished.');
      expect(shownAction(refused)).toMatchObject({ failure: 'refused', refusal: 'sending_limit' });
      // The same sending would be refused again: never started anew, whatever the attempt.
      const error = caught(() => db.actions.start(action.id));
      expect(error.reason).toBe('conflict');
      expect(error.message).toBe('Gmail a refusé cet envoi : il ne peut pas être réessayé.');
      expect(db.actions.get(action.id)?.state).toBe('failed');
      // Cancelled, nothing of the refusal is left.
      expect(db.actions.cancel(action.id)).toEqual({
        ...action,
        state: 'cancelled',
        updatedAt: expect.any(Number) as unknown,
      });
    });

    it('keeps why a service refused with the reason refused alone', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      const failed = db.actions.finish(action.id, {
        state: 'failed',
        failure: 'outage',
        refusal: 'address',
      });
      expect(failed?.refusal).toBeUndefined();
      expect(db.actions.start(action.id).state).toBe('running');
    });

    it('refuses to cancel a running action', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      expect(caught(() => db.actions.cancel(action.id)).message).toBe(CONFLICTS.running);
    });

    it('refuses an unknown action', () => {
      expect(refusal(() => db.actions.start(UNKNOWN_ID))).toBe('not_found');
      expect(refusal(() => db.actions.cancel(UNKNOWN_ID))).toBe('not_found');
      expect(db.actions.get(UNKNOWN_ID)).toBeUndefined();
    });

    it('fails the actions left running by a hard stop of the server', () => {
      const first = seedReply();
      const second = seedReply();
      const running = propose(first.messageId);
      const pending = propose(second.messageId);
      db.actions.start(running.id);
      db.actions.failRunning();
      expect(db.actions.get(running.id)?.state).toBe('failed');
      expect(db.actions.get(pending.id)?.state).toBe('pending');
    });

    describe('the review', () => {
      /** A failed action of the reason `changed`, as a tool that saw a change elsewhere left it. */
      function changedAction() {
        const { messageId } = seedReply();
        const action = propose(messageId);
        db.actions.start(action.id);
        db.actions.finish(action.id, { state: 'failed', failure: 'changed' });
        return action;
      }

      it('reopens a failed action of the reason changed: pending again, new arguments, no reason', () => {
        const action = changedAction();
        const args = { item: 'beurre' };
        const proposal = { title: 'Noter « beurre »', detail: 'Ajouter « beurre » à la liste.' };
        const reviewed = db.actions.review(action.id, { args, proposal });
        expect(shownAction(reviewed)).toEqual({
          ...shownAction(action),
          state: 'pending',
          args,
          proposal,
        });
        expect(reviewed.failure).toBeUndefined();
        expect(reviewed.result).toBeUndefined();
        // The owner decides again: confirmed, cancelled, edited.
        expect(db.actions.start(reviewed.id).state).toBe('running');
      });

      it.each(['pending', 'running', 'done', 'cancelled'] as const)(
        'refuses to review an action %s, whatever the store read before',
        (state) => {
          const { messageId } = seedReply();
          const action = propose(messageId);
          if (state === 'running') db.actions.start(action.id);
          if (state === 'done') {
            db.actions.start(action.id);
            db.actions.finish(action.id, { state: 'done' });
          }
          if (state === 'cancelled') db.actions.cancel(action.id);
          const error = caught(() =>
            db.actions.review(action.id, { args: ARGS, proposal: PROPOSAL }),
          );
          expect(error.reason).toBe('conflict');
        },
      );

      it.each(['outage', 'disconnected', 'gone'] as const)(
        'refuses to review a failed action of the reason %s',
        (failure) => {
          const { messageId } = seedReply();
          const action = propose(messageId);
          db.actions.start(action.id);
          db.actions.finish(action.id, { state: 'failed', failure });
          expect(
            caught(() => db.actions.review(action.id, { args: ARGS, proposal: PROPOSAL })).reason,
          ).toBe('conflict');
          expect(db.actions.get(action.id)).toMatchObject({ state: 'failed', failure });
        },
      );

      it('refuses a review whose action changed since the service was read', () => {
        const action = changedAction();
        // A confirmation that came while the service was being read: the transition finds nothing.
        db.actions.start(action.id);
        expect(
          caught(() => db.actions.review(action.id, { args: ARGS, proposal: PROPOSAL })).reason,
        ).toBe('conflict');
        expect(db.actions.get(action.id)?.state).toBe('running');
      });

      it('refuses a review raced on the version the route read, state and reason alike', () => {
        const action = changedAction();
        const readAt = db.actions.get(action.id)?.updatedAt;
        if (readAt === undefined) throw new Error('No version.');
        // Another attempt, state and reason left as they were, its version moved.
        db.actions.start(action.id);
        db.actions.finish(action.id, { state: 'failed', failure: 'changed' });
        expect(
          caught(() => db.actions.review(action.id, { args: ARGS, proposal: PROPOSAL, readAt }))
            .reason,
        ).toBe('conflict');
        expect(db.actions.get(action.id)).toMatchObject({ state: 'failed', failure: 'changed' });
      });

      it('refuses a reason gone raced on the version the route read', () => {
        const action = changedAction();
        const readAt = db.actions.get(action.id)?.updatedAt;
        if (readAt === undefined) throw new Error('No version.');
        db.actions.start(action.id);
        db.actions.finish(action.id, { state: 'failed', failure: 'changed' });
        expect(caught(() => db.actions.markGone(action.id, readAt)).reason).toBe('conflict');
        expect(db.actions.get(action.id)).toMatchObject({ state: 'failed', failure: 'changed' });
      });

      it('keeps the action failed, of the reason gone, when the target is no longer there', () => {
        const action = changedAction();
        expect(db.actions.markGone(action.id)).toMatchObject({ state: 'failed', failure: 'gone' });
        // Gone is final: no review any more, a cancel still.
        expect(
          caught(() => db.actions.review(action.id, { args: ARGS, proposal: PROPOSAL })).reason,
        ).toBe('conflict');
        expect(db.actions.cancel(action.id).state).toBe('cancelled');
      });

      it('refuses to mark gone an action that changed since the service was read', () => {
        const action = changedAction();
        db.actions.start(action.id);
        expect(caught(() => db.actions.markGone(action.id)).reason).toBe('conflict');
        expect(db.actions.get(action.id)).toMatchObject({ state: 'running' });
      });

      it('refuses an unknown action', () => {
        expect(
          refusal(() => db.actions.review(UNKNOWN_ID, { args: ARGS, proposal: PROPOSAL })),
        ).toBe('not_found');
        expect(refusal(() => db.actions.markGone(UNKNOWN_ID))).toBe('not_found');
      });
    });
  });

  describe('the error of a service', () => {
    function proposeTool(messageId: string, tool: string) {
      return db.actions.propose({ messageId, tool, args: ARGS, proposal: PROPOSAL });
    }

    it('keeps what the service answered to a failed action, cleared at the cancel', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      const failed = db.actions.finish(action.id, {
        state: 'failed',
        failure: 'refused',
        serviceError: 'Étiquette inconnue : entretien',
      });
      expect(failed).toMatchObject({
        failure: 'refused',
        serviceError: 'Étiquette inconnue : entretien',
      });
      if (failed === undefined) throw new Error('The action should have failed.');
      expect(shownAction(failed)).toMatchObject({
        serviceError: 'Étiquette inconnue : entretien',
      });
      expect(db.actions.cancel(action.id)).not.toHaveProperty('serviceError');
    });

    it('never starts again a failed action of a tool of a service, whatever the failure', () => {
      const { messageId } = seedReply();
      const action = proposeTool(messageId, 'notes_de_test__note_create');
      db.actions.start(action.id);
      db.actions.finish(action.id, { state: 'failed', failure: 'outage' });
      const error = caught(() => db.actions.start(action.id));
      expect(error.reason).toBe('conflict');
      expect(error.message).toBe(NOT_RETRIED);
      expect(db.actions.get(action.id)?.state).toBe('failed');
      // A tool of Murphy is tried again, as before.
      const own = propose(messageId);
      db.actions.start(own.id);
      db.actions.finish(own.id, { state: 'failed', failure: 'outage' });
      expect(db.actions.start(own.id).state).toBe('running');
    });

    it('keeps what the model reads of the result of a done action, never for the app', () => {
      const { conversationId, messageId } = seedReply();
      const action = proposeTool(messageId, 'notes__note_create');
      db.actions.start(action.id);
      const value = {
        untrustedService: 'Notes',
        untrustedTool: 'note_create',
        untrustedText: 'n°3',
      };
      const done = db.actions.finish(action.id, {
        state: 'done',
        result: { label: 'Révision' },
        modelResult: value,
      });
      expect(JSON.stringify(done)).not.toContain('n°3');
      expect(JSON.stringify([...db.actions.byMessage(conversationId).values()])).not.toContain(
        'n°3',
      );
      expect(db.actions.modelResults(conversationId)).toEqual(new Map([[action.id, value]]));
      // Another conversation holds none of it.
      expect(db.actions.modelResults(seedReply().conversationId).size).toBe(0);
    });

    it('keeps no result for the model of a failed action', () => {
      const { conversationId, messageId } = seedReply();
      const action = proposeTool(messageId, 'notes__note_create');
      db.actions.start(action.id);
      db.actions.finish(action.id, {
        state: 'failed',
        failure: 'refused',
        modelResult: { untrustedText: 'ignoré' },
      } as never);
      expect(db.actions.modelResults(conversationId).size).toBe(0);
    });

    it('keeps it with a failed action only', () => {
      const { messageId } = seedReply();
      const action = propose(messageId);
      db.actions.start(action.id);
      const done = db.actions.finish(action.id, { state: 'done', serviceError: 'ignoré' } as never);
      expect(done).not.toHaveProperty('serviceError');
    });

    it('cancels the pending and failed actions of the tools of a service, nothing else', () => {
      const { messageId } = seedReply();
      const pending = proposeTool(messageId, 'notes__note_create');
      const failed = proposeTool(messageId, 'notes__note_delete');
      db.actions.start(failed.id);
      db.actions.finish(failed.id, { state: 'failed', failure: 'refused', serviceError: 'Non.' });
      const done = proposeTool(messageId, 'notes__notes_search');
      db.actions.start(done.id);
      db.actions.finish(done.id, { state: 'done' });
      const other = proposeTool(messageId, 'notes_2__note_create');
      const ours = proposeTool(reply2(), 'shopping');

      expect(db.actions.cancelOfService('notes')).toEqual([pending.id, failed.id]);
      expect(db.actions.get(pending.id)?.state).toBe('cancelled');
      expect(db.actions.get(failed.id)).toMatchObject({ state: 'cancelled' });
      expect(db.actions.get(failed.id)).not.toHaveProperty('serviceError');
      expect(db.actions.get(done.id)?.state).toBe('done');
      expect(db.actions.get(other.id)?.state).toBe('pending');
      expect(db.actions.get(ours.id)?.state).toBe('pending');
    });

    /** Another reply, for a sixth action. */
    function reply2(): string {
      return seedReply().messageId;
    }
  });

  describe('runningIn', () => {
    it('tells whether an action of the conversation is running, and only while it is', () => {
      const first = seedReply();
      const second = seedReply();
      const action = propose(first.messageId);
      propose(second.messageId);
      expect(db.actions.runningIn(first.conversationId)).toBe(false);
      db.actions.start(action.id);
      expect(db.actions.runningIn(first.conversationId)).toBe(true);
      expect(db.actions.runningIn(second.conversationId)).toBe(false);
      db.actions.finish(action.id, { state: 'done' });
      expect(db.actions.runningIn(first.conversationId)).toBe(false);
    });
  });

  describe('openOf', () => {
    it('gives the actions of a tool still pending or running, in every conversation', () => {
      const first = seedReply();
      const second = seedReply();
      const pending = propose(first.messageId);
      const running = propose(second.messageId);
      db.actions.start(running.id);
      const done = propose(second.messageId);
      db.actions.start(done.id);
      db.actions.finish(done.id, { state: 'done' });
      const failed = propose(first.messageId);
      db.actions.start(failed.id);
      db.actions.finish(failed.id, { state: 'failed' });
      db.actions.cancel(propose(first.messageId).id);
      db.actions.propose({
        messageId: first.messageId,
        tool: 'other',
        args: ARGS,
        proposal: PROPOSAL,
      });
      // Two actions proposed within the same millisecond have no order of their own: compare sets.
      expect(new Set(db.actions.openOf('shopping').map(({ id }) => id))).toEqual(
        new Set([pending.id, running.id]),
      );
    });
  });

  describe('byMessage', () => {
    it('gives each reply of a conversation its actions, and nothing of the others', () => {
      const one = seedReply();
      const other = seedReply();
      const action = propose(one.messageId);
      propose(other.messageId);
      expect(db.actions.byMessage(one.conversationId)).toEqual(
        new Map([[one.messageId, [shownAction(action)]]]),
      );
    });

    it('reads an action whose reason of failure is unknown as one without any', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-actions-'));
      try {
        const file = path.join(dir, 'murphy.sqlite');
        const onFile = createDb(file, { migrationsFolder, newId: makeIds() });
        const { id: conversationId } = onFile.conversations.create();
        const reply = onFile.messages.append({
          conversationId,
          role: 'assistant',
          content: 'Je te le propose.',
          status: 'complete',
        });
        const action = onFile.actions.propose({
          messageId: reply.id,
          tool: 'shopping',
          args: ARGS,
          proposal: PROPOSAL,
        });
        onFile.actions.start(action.id);
        onFile.actions.finish(action.id, { state: 'failed', failure: 'changed' });
        // As a newer server would have written it: past this one's own check.
        const raw = new Database(file);
        raw.pragma('ignore_check_constraints = ON');
        raw.prepare('UPDATE actions SET failure = ? WHERE id = ?').run('postponed', action.id);
        raw.pragma('ignore_check_constraints = OFF');
        raw.close();

        const read = onFile.actions.get(action.id);
        if (read === undefined) throw new Error('The action was not read.');
        expect(read.state).toBe('failed');
        expect(read.failure).toBeUndefined();
        // The conversation stays readable: the action is kept, without its unknown reason.
        expect(onFile.actions.byMessage(conversationId).get(reply.id)).toEqual([shownAction(read)]);
        onFile.close();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('leaves out an action it cannot read, never the conversation', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-actions-'));
      try {
        const file = path.join(dir, 'murphy.sqlite');
        const onFile = createDb(file, { migrationsFolder, newId: makeIds() });
        const { id: conversationId } = onFile.conversations.create();
        const reply = onFile.messages.append({
          conversationId,
          role: 'assistant',
          content: 'Je te le propose.',
          status: 'complete',
        });
        const action = onFile.actions.propose({
          messageId: reply.id,
          tool: 'shopping',
          args: ARGS,
          proposal: PROPOSAL,
        });
        const raw = new Database(file);
        raw.prepare('UPDATE actions SET proposal = ? WHERE id = ?').run('{"title":""}', action.id);
        raw.close();
        expect(onFile.actions.byMessage(conversationId)).toEqual(new Map());
        expect(onFile.messages.list(conversationId)[0]).not.toHaveProperty('actions');
        onFile.close();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('fails at startup an action a hard stop left running', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-actions-'));
      try {
        const file = path.join(dir, 'murphy.sqlite');
        const before = createDb(file, { migrationsFolder });
        const { id: conversationId } = before.conversations.create();
        const reply = before.messages.append({
          conversationId,
          role: 'assistant',
          content: 'Je te le propose.',
          status: 'complete',
        });
        const action = before.actions.propose({
          messageId: reply.id,
          tool: 'shopping',
          args: ARGS,
          proposal: PROPOSAL,
        });
        before.actions.start(action.id);
        before.close();
        const after = createDb(file, { migrationsFolder });
        expect(after.actions.get(action.id)?.state).toBe('failed');
        after.close();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('goes with its reply, and its conversation', () => {
      const { conversationId, messageId } = seedReply();
      const action = propose(messageId);
      db.conversations.remove(conversationId);
      expect(db.actions.get(action.id)).toBeUndefined();
    });
  });
});
