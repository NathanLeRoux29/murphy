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

/**
 * A base whose clock stands at noon on `today`, with a program of 6 weeks from `startDay`: its
 * phase without sentence, as before #470, unless `focus` gives one.
 */
function base(startDay: string, day: string, reviewWeekday?: number, focus?: string) {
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
    phases: [
      { name: 'Reprise', startWeek: 1, endWeek: 6, ...(focus === undefined ? {} : { focus }) },
    ],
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

const OFFER =
  'Après le bilan, propose aussi, en une phrase, de décrire les phases du programme ' +
  '(une seule fois ; s’il refuse, n’insiste pas) : la carte de training_phases_describe ' +
  'viendra dans une réponse suivante, s’il accepte, pour garder une seule carte par réponse.';

/** The offer as reviews made it before #519, two cards in one reply: kept in their history. */
const OFFER_BEFORE_519 =
  'Après le bilan, propose aussi de décrire les phases du programme avec ' +
  'training_phases_describe (une seule fois ; s’il refuse, n’insiste pas).';

describe('the offer to describe the phases at the review (#471)', () => {
  it('is made once, at the first review, whatever came of it', () => {
    const program = base('2026-12-14', '2026-12-20');
    const first = program.review('2026-12-20');
    expect(first.prompt).toContain(PROPOSES);
    expect(first.prompt.endsWith(` ${OFFER}`)).toBe(true);
    expect(program.review('2026-12-27').prompt).not.toContain(OFFER);
  });

  it('stays in the instruction of the review that made it: the same turn, never a second one', () => {
    const program = base('2026-12-14', '2026-12-20');
    const first = program.review('2026-12-20');
    if (db === undefined) throw new Error('No base.');
    // The turn began: its instruction is the one of its reply.
    const { conversationId } = trainingTurnConversation(db, REVIEW, '2026-12-20');
    db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
      prompt: first.prompt,
    });
    expect(program.review('2026-12-21').prompt).toBe(first.prompt);
  });

  it('is not added to a review that already ran without it: refused as answered, made at the next', () => {
    // The instruction of the review of week 1 without the offer: all phases described.
    const plain = base('2026-12-14', '2026-12-20', undefined, 'Courir.').review(
      '2026-12-20',
    ).prompt;
    db?.close();
    const program = base('2026-12-14', '2026-12-20');
    if (db === undefined) throw new Error('No base.');
    // The review of week 1 ran before the offer existed.
    const { conversationId } = trainingTurnConversation(db, REVIEW, '2026-12-20');
    db.messages.append({
      conversationId,
      role: 'assistant',
      content: 'Bilan.',
      status: 'complete',
      prompt: plain,
    });
    expect(program.review('2026-12-21').prompt).toBe(plain);
    expect(program.review('2026-12-27').prompt).toContain(OFFER);
  });

  it('keeps the offer of a review that already made it in its former words: never a second turn (#519)', () => {
    const program = base('2026-12-14', '2026-12-20');
    const first = program.review('2026-12-20');
    if (db === undefined) throw new Error('No base.');
    const before = first.prompt.replace(OFFER, OFFER_BEFORE_519);
    expect(before).not.toBe(first.prompt);
    const { conversationId } = trainingTurnConversation(db, REVIEW, '2026-12-20');
    db.messages.append({
      conversationId,
      role: 'assistant',
      content: 'Bilan.',
      status: 'complete',
      prompt: before,
    });
    expect(program.review('2026-12-21').prompt).toBe(before);
  });

  it('is not made when every phase is described', () => {
    const program = base('2026-12-14', '2026-12-20', undefined, 'Courir sans douleur.');
    expect(program.review('2026-12-20').prompt).not.toContain(OFFER);
  });

  it('is not made at a checkpoint, but at the review after it', () => {
    const program = base('2026-12-19', '2026-12-20');
    expect(program.review('2026-12-20').prompt).not.toContain(OFFER);
    expect(program.review('2026-12-27').prompt).toContain(OFFER);
  });
});
