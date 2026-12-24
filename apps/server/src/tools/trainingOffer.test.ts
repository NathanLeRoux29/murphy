import type { Action, Message } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import type { Db } from '../db/client.js';
import { EXERCISE_SEARCH_TOOL_NAME, TRAINING_READ_TOOL_NAME } from './trainingRead.js';
import { TRAINING_HELD_TOOL_NAMES, trainingConversation } from './trainingOffer.js';
import { TRAINING_PAIN_TOOL_NAME } from './trainingPain.js';
import { TRAINING_PHASES_TOOL_NAME } from './trainingPhases.js';
import { TRAINING_PROGRAM_TOOL_NAME, TRAINING_WEEK_TOOL_NAME } from './trainingPlan.js';
import { TRAINING_LOG_TOOL_NAME, TRAINING_SESSION_CHANGE_TOOL_NAME } from './trainingSession.js';

const CONVERSATION_ID = '7c4a5bd6-3f1e-4c9a-9b0e-2d8f6a1e5c33';

/** A base whose conversation is tied to no week and no session, unless told. */
function base({ week = false, session = false } = {}): Pick<Db, 'training'> {
  return {
    training: {
      conversationWeek: (id: string) =>
        week && id === CONVERSATION_ID ? { programId: 'p', weekNumber: 1 } : undefined,
      conversationSession: (id: string) => (session && id === CONVERSATION_ID ? 's' : undefined),
    },
  } as unknown as Pick<Db, 'training'>;
}

function reply(fields: Partial<Message>): Message {
  return {
    id: 'm',
    conversationId: CONVERSATION_ID,
    role: 'assistant',
    content: 'Plus tôt.',
    status: 'complete',
    createdAt: '2026-12-24T10:00:00.000Z',
    ...fields,
  };
}

describe('TRAINING_HELD_TOOL_NAMES', () => {
  it('are every tool of the training but its reading', () => {
    expect([...TRAINING_HELD_TOOL_NAMES].sort()).toEqual(
      [
        EXERCISE_SEARCH_TOOL_NAME,
        TRAINING_PROGRAM_TOOL_NAME,
        TRAINING_WEEK_TOOL_NAME,
        TRAINING_PHASES_TOOL_NAME,
        TRAINING_SESSION_CHANGE_TOOL_NAME,
        TRAINING_LOG_TOOL_NAME,
        TRAINING_PAIN_TOOL_NAME,
      ].sort(),
    );
    expect(TRAINING_HELD_TOOL_NAMES).not.toContain(TRAINING_READ_TOOL_NAME);
  });
});

describe('trainingConversation', () => {
  it('is false for a conversation that never touched the training', () => {
    const history = [
      reply({ activity: [{ label: 'a cherché', state: 'done', tool: 'web_search' }] }),
    ];
    expect(trainingConversation(base(), CONVERSATION_ID, history)).toBe(false);
    expect(trainingConversation(base(), CONVERSATION_ID, [])).toBe(false);
  });

  it('is true for the conversation of a week or of a session', () => {
    expect(trainingConversation(base({ week: true }), CONVERSATION_ID, [])).toBe(true);
    expect(trainingConversation(base({ session: true }), CONVERSATION_ID, [])).toBe(true);
  });

  it('is true once a reply of the conversation read the training', () => {
    const history = [
      reply({
        activity: [{ label: 'a lu', state: 'done', tool: TRAINING_READ_TOOL_NAME }],
      }),
    ];
    expect(trainingConversation(base(), CONVERSATION_ID, history)).toBe(true);
  });

  it('is true once a reply of the conversation proposed a card of the training', () => {
    const action = { tool: TRAINING_WEEK_TOOL_NAME } as Action;
    expect(trainingConversation(base(), CONVERSATION_ID, [reply({ actions: [action] })])).toBe(
      true,
    );
  });
});
