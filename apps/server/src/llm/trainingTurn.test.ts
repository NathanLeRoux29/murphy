import type { TrainingTurnRequest } from '@murphy/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { gym } from '../../test/trainingTools.js';
import { createDb, type Db } from '../db/client.js';
import { trainingTurnConversation, trainingTurnPrompt } from './trainingTurn.js';

/*
 * The week the review speaks of, with the weeks from Monday to Sunday (#469): the last week whose
 * review day has come, and a checkpoint (« point d'étape ») while the review day of the first week
 * has not come yet — the first weekend of a long first week.
 */

const REVIEW: TrainingTurnRequest = { reason: 'week-review' };

let db: Db | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

/** A base whose clock stands at noon on `today`, with a program of 6 weeks from `startDay`. */
function base(startDay: string, day: string, reviewWeekday?: number) {
  let clock = Date.parse(`${day}T12:00:00.000Z`);
  const opened = createDb(':memory:', {
    migrationsFolder: new URL('../../drizzle', import.meta.url).pathname,
    now: () => clock,
  });
  db = opened;
  if (reviewWeekday !== undefined) {
    opened.training.putProfile({
      goal: 'Courir un trail',
      level: 'beginner',
      availability: {
        sessionsPerWeek: 3,
        maxWeekdayMinutes: 60,
        maxWeekendMinutes: 90,
        excludedWeekdays: [],
      },
      reviewWeekday,
    });
  }
  opened.training.createProgram({
    title: 'Remise en forme',
    goal: 'Courir un trail de 25 km',
    startDay,
    weeks: 6,
    phases: [{ name: 'Reprise', startWeek: 1, endWeek: 6 }],
    sessions: [gym({ day: startDay })],
  });
  return {
    /** The review opened on `today`: its week and its instruction. */
    review(today: string) {
      clock = Date.parse(`${today}T12:00:00.000Z`);
      const { conversationId, weekNumber } = trainingTurnConversation(opened, REVIEW, today);
      return { weekNumber, prompt: trainingTurnPrompt(opened, conversationId, REVIEW) };
    },
  };
}

const PROPOSES = 'propose-la avec training_week_propose';

describe('the week of the review', () => {
  it('is the week that ends, opened on Sunday evening or on Monday morning', () => {
    const program = base('2026-12-14', '2026-12-20');
    const sunday = program.review('2026-12-20');
    expect(sunday.weekNumber).toBe(1);
    expect(sunday.prompt).toContain('fais le bilan de la semaine 1');
    expect(sunday.prompt).toContain(PROPOSES);
    const monday = program.review('2026-12-21');
    expect(monday.weekNumber).toBe(1);
    expect(monday.prompt).toContain('fais le bilan de la semaine 1');
    expect(program.review('2026-12-27').weekNumber).toBe(2);
    expect(program.review('2026-12-28').weekNumber).toBe(2);
  });

  it('is a checkpoint on the first Sunday of a long first week, proposing no week', () => {
    const program = base('2026-12-19', '2026-12-20');
    const first = program.review('2026-12-20');
    expect(first.weekNumber).toBe(1);
    expect(first.prompt).toContain('point');
    expect(first.prompt).toContain("La semaine 1 continue jusqu'au dimanche 27 décembre");
    expect(first.prompt).toContain('sans proposer de semaine');
    expect(first.prompt).toContain('la semaine 2 viendra au bilan du dimanche 27 décembre');
    expect(first.prompt).not.toContain(PROPOSES);
    // The second Sunday, the review of the long week: it proposes week 2.
    const second = program.review('2026-12-27');
    expect(second.weekNumber).toBe(1);
    expect(second.prompt).toContain('fais le bilan de la semaine 1');
    expect(second.prompt).toContain(PROPOSES);
    expect(program.review('2026-12-28').prompt).toContain(PROPOSES);
  });

  it('follows the review day of the profile', () => {
    // On Wednesday: the long first week from a Saturday holds one, the 23rd.
    const program = base('2026-12-19', '2026-12-20', 3);
    expect(program.review('2026-12-22')).toMatchObject({ weekNumber: 1 });
    expect(program.review('2026-12-22').prompt).not.toContain(PROPOSES);
    expect(program.review('2026-12-23').prompt).toContain(PROPOSES);
    expect(program.review('2026-12-30')).toMatchObject({ weekNumber: 2 });
  });

  it('reviews a short first week without a review day once it is over', () => {
    // From a Thursday, with the review on Tuesday: week 1 (Thursday to Sunday) holds none.
    const program = base('2026-12-17', '2026-12-20', 2);
    const sunday = program.review('2026-12-20');
    expect(sunday.weekNumber).toBe(1);
    expect(sunday.prompt).toContain("La semaine 1 continue jusqu'au dimanche 20 décembre");
    expect(sunday.prompt).not.toContain(PROPOSES);
    const monday = program.review('2026-12-21');
    expect(monday.weekNumber).toBe(1);
    expect(monday.prompt).toContain(PROPOSES);
    expect(program.review('2026-12-22').weekNumber).toBe(2);
  });
});
