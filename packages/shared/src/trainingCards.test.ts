import { describe, expect, it } from 'vitest';
import { MAX_SESSIONS_PER_WEEK, MAX_TRAINING_PAINS } from './training';
import {
  MAX_TRAINING_CARD_CHANGES,
  MAX_TRAINING_CHANGE_LENGTH,
  trainingCardSchema,
} from './trainingCards';

const ID = '00000000-0000-4000-8000-000000000001';

function accepts(value: unknown): void {
  expect(trainingCardSchema.safeParse(value).success).toBe(true);
}

function refuses(value: unknown): void {
  expect(trainingCardSchema.safeParse(value).success).toBe(false);
}

/** The session a card points at. */
const session = {
  id: ID,
  type: 'run',
  title: 'Fractionné court',
  day: '2026-12-18',
  time: '18:30',
};

/** A session of the first week of a program to create: no id yet. */
const planned = {
  type: session.type,
  title: session.title,
  day: session.day,
  time: session.time,
};

const changes = [
  { tone: 'up', text: 'Sortie longue : 1 h 10 → 1 h 20' },
  { tone: 'down', text: 'Fractionné de vendredi : reporté' },
  { tone: 'same', text: 'Salle mercredi et trail samedi : gardés' },
];

describe('trainingCardSchema · program', () => {
  const program = (overrides: Record<string, unknown> = {}) => ({
    kind: 'program',
    title: 'Remise en forme → trail 25 km',
    goal: 'Courir un trail de 25 km',
    startDay: '2026-12-14',
    weeks: 12,
    phases: [
      { name: 'Reprise', startWeek: 1, endWeek: 3 },
      { name: 'Développement', startWeek: 4, endWeek: 10 },
      { name: 'Affûtage', startWeek: 11, endWeek: 12 },
    ],
    sessions: [{ ...planned, day: '2026-12-15', plannedMinutes: 45 }],
    painZones: ['Genou droit', 'Bas du dos'],
    review: { weekday: 0, time: '19:00' },
    ...overrides,
  });

  it('shows the program to create', () => {
    expect(trainingCardSchema.parse(program())).toEqual(program());
  });

  it('refuses phases that do not fit its weeks', () => {
    refuses(program({ weeks: 10 }));
    refuses(
      program({
        phases: [
          { name: 'A', startWeek: 1, endWeek: 6 },
          { name: 'B', startWeek: 5, endWeek: 12 },
        ],
      }),
    );
  });

  it('caps the sessions of its first week and the pains', () => {
    const sessions = Array.from({ length: MAX_SESSIONS_PER_WEEK }, () => ({
      ...planned,
      plannedMinutes: 30,
    }));
    accepts(program({ sessions }));
    refuses(program({ sessions: [...sessions, sessions[0]] }));
    const zones = Array.from({ length: MAX_TRAINING_PAINS + 1 }, (_, i) => `Zone ${String(i)}`);
    refuses(program({ painZones: zones }));
    accepts(program({ painZones: zones.slice(1) }));
  });

  it('refuses a review at an hour out of range', () => {
    refuses(program({ review: { weekday: 0, time: '19h' } }));
    refuses(program({ review: { weekday: 7, time: '19:00' } }));
  });
});

describe('trainingCardSchema · week', () => {
  const week = (overrides: Record<string, unknown> = {}) => ({
    kind: 'week',
    weekNumber: 4,
    startDay: '2026-12-21',
    endDay: '2026-12-27',
    sessionCount: 5,
    totalMinutes: 250,
    changes,
    ...overrides,
  });

  it('shows the week proposed and its changes', () => {
    expect(trainingCardSchema.parse(week())).toEqual(week());
  });

  it('wants one change at least, and caps them', () => {
    refuses(week({ changes: [] }));
    const many = Array.from({ length: MAX_TRAINING_CARD_CHANGES }, () => changes[0]);
    accepts(week({ changes: many }));
    refuses(week({ changes: [...many, changes[0]] }));
  });

  it('refuses an unknown tone, and a change too long or empty once cleaned', () => {
    refuses(week({ changes: [{ tone: 'green', text: 'Gainage ajouté' }] }));
    refuses(week({ changes: [{ tone: 'up', text: 'a'.repeat(MAX_TRAINING_CHANGE_LENGTH + 1) }] }));
    refuses(week({ changes: [{ tone: 'up', text: ' ​ ' }] }));
  });

  it('cleans the text of a change', () => {
    const parsed = trainingCardSchema.parse(
      week({ changes: [{ tone: 'up', text: 'Gainage​\najouté' }] }),
    );
    expect(parsed.kind === 'week' && parsed.changes[0]?.text).toBe('Gainage ajouté');
  });

  it('refuses a week that ends before it starts, or holds too much', () => {
    refuses(week({ endDay: '2026-12-20' }));
    refuses(week({ sessionCount: MAX_SESSIONS_PER_WEEK + 1 }));
    refuses(week({ totalMinutes: -1 }));
    accepts(week({ sessionCount: 0, totalMinutes: 0 }));
  });
});

describe('trainingCardSchema · a session changed', () => {
  it('shows a session adjusted, with its changes', () => {
    accepts({
      kind: 'session_adjust',
      session,
      changes: [{ tone: 'up', text: 'Squat avec haltères : 16 kg → 18 kg' }],
    });
    refuses({ kind: 'session_adjust', session, changes: [] });
  });

  it('shows a session moved, and whether its event follows', () => {
    accepts({
      kind: 'session_move',
      session,
      to: { day: '2026-12-17', time: '18:30' },
      calendarFollows: true,
    });
    accepts({
      kind: 'session_move',
      session: { ...session, time: null },
      to: { day: '2026-12-17', time: null },
      calendarFollows: false,
    });
    refuses({
      kind: 'session_move',
      session,
      to: { day: '2026-02-30', time: null },
      calendarFollows: false,
    });
    refuses({ kind: 'session_move', session, to: { day: '2026-12-17', time: null } });
  });

  it('shows a session postponed to a week, or skipped', () => {
    accepts({ kind: 'session_postpone', session, toWeekNumber: 4, calendarFollows: true });
    refuses({ kind: 'session_postpone', session, toWeekNumber: 0, calendarFollows: true });
    accepts({ kind: 'session_skip', session, calendarFollows: false });
  });

  it('refuses a session of an unknown type or on a day the calendar does not hold', () => {
    refuses({
      kind: 'session_skip',
      session: { ...session, type: 'swim' },
      calendarFollows: false,
    });
    refuses({
      kind: 'session_skip',
      session: { ...session, day: '2026-11-31' },
      calendarFollows: false,
    });
  });
});

describe('trainingCardSchema · session_log', () => {
  const log = (overrides: Record<string, unknown> = {}) => ({
    kind: 'session_log',
    session,
    exercises: [],
    run: {
      distanceMeters: 7400,
      durationSeconds: 2780,
      elevationGainMeters: 40,
      intervalsDone: 10,
      note: null,
    },
    feedback: { difficulty: 7, form: 'normal' },
    pains: [{ zone: 'Genou droit', value: 2 }],
    note: 'Genou ok',
    ...overrides,
  });

  it('shows a run told to Murphy', () => {
    expect(trainingCardSchema.parse(log())).toEqual(log());
  });

  it('shows a gym session, its sets done', () => {
    accepts(
      log({
        session: { ...session, type: 'gym' },
        run: null,
        exercises: [
          {
            name: 'Squat avec haltères',
            sets: [
              { reps: 10, loadKg: 16, durationSeconds: null },
              { reps: 8, loadKg: 16, durationSeconds: null },
            ],
          },
          { name: 'Gainage', sets: [{ reps: null, loadKg: null, durationSeconds: 45 }] },
        ],
      }),
    );
  });

  it('refuses a set without repetitions nor duration, and an exercise without sets', () => {
    refuses(
      log({
        exercises: [{ name: 'Squat', sets: [{ reps: null, loadKg: 16, durationSeconds: null }] }],
      }),
    );
    refuses(log({ exercises: [{ name: 'Squat', sets: [] }] }));
  });

  it('caps the exercises and their sets', () => {
    const set = { reps: 10, loadKg: null, durationSeconds: null };
    const sets = Array.from({ length: 20 }, () => set);
    accepts(log({ exercises: [{ name: 'Squat', sets }] }));
    refuses(log({ exercises: [{ name: 'Squat', sets: [...sets, set] }] }));
    const exercises = Array.from({ length: 20 }, () => ({ name: 'Squat', sets: [set] }));
    accepts(log({ exercises }));
    refuses(log({ exercises: [...exercises, exercises[0]] }));
  });

  it('refuses a run without duration, a pain out of range, a difficulty out of range', () => {
    refuses(log({ run: { ...log().run, durationSeconds: null } }));
    refuses(log({ pains: [{ zone: 'Genou droit', value: 11 }] }));
    refuses(log({ feedback: { difficulty: 0, form: 'normal' } }));
  });

  it('refuses a card that records nothing', () => {
    refuses(log({ exercises: [], run: null, feedback: null, pains: [], note: null }));
    accepts(log({ exercises: [], run: null, feedback: null, pains: [] }));
  });
});

describe('trainingCardSchema · pain', () => {
  const fields = {
    zone: 'Genou droit',
    description: null,
    since: 'Depuis 6 mois',
    trigger: 'Les escaliers',
  };

  it('shows a pain to follow, without id yet', () => {
    accepts({ kind: 'pain', operation: 'create', pain: { id: null, ...fields } });
    refuses({ kind: 'pain', operation: 'create', pain: { id: ID, ...fields } });
  });

  it('shows a pain changed, with what it had before', () => {
    accepts({
      kind: 'pain',
      operation: 'update',
      pain: { id: ID, ...fields },
      before: { trigger: 'La descente' },
    });
    refuses({ kind: 'pain', operation: 'update', pain: { id: null, ...fields } });
  });

  it('shows a pain closed', () => {
    accepts({ kind: 'pain', operation: 'resolve', pain: { id: ID, ...fields } });
    refuses({ kind: 'pain', operation: 'resolve', pain: { id: null, ...fields } });
  });

  it('refuses a zone too long and an unknown operation', () => {
    refuses({
      kind: 'pain',
      operation: 'create',
      pain: { ...fields, id: null, zone: 'a'.repeat(61) },
    });
    refuses({ kind: 'pain', operation: 'delete', pain: { id: ID, ...fields } });
  });

  it('refuses what came before on a creation', () => {
    refuses({
      kind: 'pain',
      operation: 'create',
      pain: { id: null, ...fields },
      before: { zone: 'Genou' },
    });
  });
});

describe('trainingCardSchema', () => {
  it('refuses an unknown kind', () => {
    refuses({ kind: 'nutrition' });
  });
});
