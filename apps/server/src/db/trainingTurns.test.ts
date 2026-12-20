import { describe, expect, it } from 'vitest';

import { gym } from '../../test/trainingTools.js';
import { createDb } from './client';
import { trainingSessionTitle } from './trainingTurns';

/** 2026-12-16T12:00:00.000Z, a Wednesday. */
const NOW = Date.UTC(2026, 11, 16, 12);

function db() {
  return createDb(':memory:', {
    migrationsFolder: new URL('../../drizzle', import.meta.url).pathname,
    now: () => NOW,
  });
}

/** A program of four weeks from Monday 14 December, its session of Thursday 17 December. */
function seed() {
  const base = db();
  const program = base.training.createProgram({
    title: 'Remise en forme',
    goal: 'Courir un trail de 25 km',
    startDay: '2026-12-14',
    weeks: 4,
    phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4 }],
    sessions: [gym({ day: '2026-12-17' })],
  });
  const [session] = base.training.week(program.id, 1);
  if (session === undefined) throw new Error('No session.');
  return { base, program, session };
}

describe('trainingSessionTitle', () => {
  it('names the day of the session in French, its weekday and its month, without the year', () => {
    expect(trainingSessionTitle('2026-12-17')).toBe('Séance du jeudi 17 décembre');
    expect(trainingSessionTitle('2027-08-15')).toBe('Séance du dimanche 15 août');
  });

  it('says « 1er » for the first day of a month', () => {
    expect(trainingSessionTitle('2027-01-01')).toBe('Séance du vendredi 1er janvier');
  });
});

describe('the conversation of a session (#449)', () => {
  it('is created once, titled by its day, then found again', () => {
    const { base, session } = seed();

    const id = base.training.sessionConversation(session);

    expect(base.conversations.get(id)?.title).toBe('Séance du jeudi 17 décembre');
    expect(base.training.sessionConversation(session)).toBe(id);
    expect(base.conversations.list()).toHaveLength(1);
    expect(base.training.conversationSession(id)).toBe(session.id);
  });

  it('is never the conversation of its week, nor of another session', () => {
    const { base, program, session } = seed();
    const [other] = base.training.planSessions(program.id, 2, [gym({ day: '2026-12-23' })]);
    if (other === undefined) throw new Error('No session.');

    const own = base.training.sessionConversation(session);
    const week = base.training.weekConversation({ programId: program.id, weekNumber: 1 });

    expect(base.training.sessionConversation(other)).not.toBe(own);
    expect(week).not.toBe(own);
    expect(base.training.conversationSession(week)).toBeUndefined();
    expect(base.training.conversationWeek(own)).toBeUndefined();
  });

  it('is created again when the owner deleted it', () => {
    const { base, session } = seed();
    const id = base.training.sessionConversation(session);
    base.conversations.remove(id);

    const again = base.training.sessionConversation(session);

    expect(again).not.toBe(id);
    expect(base.training.conversationSession(id)).toBeUndefined();
    expect(base.training.conversationSession(again)).toBe(session.id);
  });
});
