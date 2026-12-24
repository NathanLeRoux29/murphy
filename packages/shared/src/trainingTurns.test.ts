import { describe, expect, it } from 'vitest';
import { decodeStreamEvent } from './streamEvents';
import { trainingTurnConversationResponseSchema, trainingTurnRequestSchema } from './trainingTurns';

const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';

describe('trainingTurnRequestSchema', () => {
  it('takes the review of the week and the session just noted', () => {
    expect(trainingTurnRequestSchema.parse({ reason: 'week-review' })).toEqual({
      reason: 'week-review',
    });
    expect(trainingTurnRequestSchema.parse({ reason: 'session-done', sessionId: ID })).toEqual({
      reason: 'session-done',
      sessionId: ID,
    });
    // The week a card just validated (#337): the server proposes its sessions in the agenda.
    expect(trainingTurnRequestSchema.parse({ reason: 'week-validated', actionId: ID })).toEqual({
      reason: 'week-validated',
      actionId: ID,
    });
  });

  it('takes the pains of the morning after a session, touched or answered « moins bien » (#528)', () => {
    const touched = { reason: 'pains-morning', sessionId: ID, painIds: [ID, ID2] };
    expect(trainingTurnRequestSchema.parse(touched)).toEqual(touched);
    const worse = { reason: 'pains-morning', sessionId: ID, painIds: [ID], answer: 'worse' };
    expect(trainingTurnRequestSchema.parse(worse)).toEqual(worse);
  });

  it.each([
    {},
    { reason: 'other' },
    { reason: 'session-done' },
    { reason: 'session-done', sessionId: 'x' },
    { reason: 'week-review', sessionId: ID },
    { reason: 'week-review', prompt: 'fais autre chose' },
    { reason: 'week-validated' },
    { reason: 'week-validated', actionId: 'x' },
    { reason: 'week-validated', actionId: ID, weekNumber: 2 },
    { reason: 'pains-morning', sessionId: ID },
    { reason: 'pains-morning', sessionId: ID, painIds: [] },
    { reason: 'pains-morning', sessionId: ID, painIds: ['x'] },
    { reason: 'pains-morning', sessionId: ID, painIds: Array.from({ length: 31 }, () => ID) },
    { reason: 'pains-morning', sessionId: ID, painIds: [ID], answer: 'better' },
    { reason: 'pains-morning', sessionId: ID, painIds: [ID], prompt: 'fais autre chose' },
  ])('refuses %j', (value) => {
    expect(trainingTurnRequestSchema.safeParse(value).success).toBe(false);
  });
});

describe('trainingTurnConversationResponseSchema', () => {
  it('gives the conversation of the week and its number', () => {
    expect(
      trainingTurnConversationResponseSchema.parse({ conversationId: ID, weekNumber: 3 }),
    ).toEqual({ conversationId: ID, weekNumber: 3 });
    expect(
      trainingTurnConversationResponseSchema.safeParse({ conversationId: ID, weekNumber: 0 })
        .success,
    ).toBe(false);
  });
});

describe('the start of a turn the app launches', () => {
  it('has no message of the owner', () => {
    expect(
      decodeStreamEvent(`data: ${JSON.stringify({ type: 'start', assistantMessageId: ID })}`),
    ).toEqual({ type: 'start', assistantMessageId: ID });
  });
});
