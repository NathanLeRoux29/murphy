import { describe, expect, it } from 'vitest';
import {
  MAX_ARCHIVED_TRAINING_PROGRAMS,
  MAX_EXERCISES_PER_SESSION,
  MAX_SESSIONS_PER_WEEK,
  MAX_SETS_PER_EXERCISE,
  MAX_TRAINING_EQUIPMENT,
  MAX_TRAINING_GOAL_LENGTH,
  MAX_TRAINING_NOTE_LENGTH,
  MAX_TRAINING_PAINS,
  MAX_TRAINING_PAIN_ZONE_LENGTH,
  MAX_TRAINING_PHASES,
  MAX_TRAINING_PROGRAM_WEEKS,
  MAX_TRAINING_TITLE_LENGTH,
  MAX_RUN_BLOCKS_PER_SESSION,
  MAX_RUN_PACE_SECONDS_PER_KM,
  MIN_RUN_PACE_SECONDS_PER_KM,
  exerciseSchema,
  trainingDaySchema,
  trainingFeedbackRequestSchema,
  trainingFeedbackSchema,
  trainingNextMorningRequestSchema,
  trainingPainCreateRequestSchema,
  trainingPainHistoryResponseSchema,
  trainingPainLogSchema,
  trainingPainSchema,
  trainingPainUpdateRequestSchema,
  trainingPainsResponseSchema,
  trainingProfileRequestSchema,
  trainingProfileResponseSchema,
  trainingProfileSchema,
  trainingProfileUpdateRequestSchema,
  trainingProgramSchema,
  trainingRunBlockSchema,
  trainingRunLogRequestSchema,
  trainingRunLogSchema,
  trainingSessionDetailSchema,
  trainingSessionExerciseSchema,
  trainingSessionRescheduleRequestSchema,
  trainingSessionSchema,
  trainingSetLogRequestSchema,
  trainingSetLogSchema,
  trainingTextSchema,
  trainingWeekResponseSchema,
} from './training';

const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';
const ID3 = '00000000-0000-4000-8000-000000000003';
const AT = '2026-12-13T10:00:00.000Z';

interface Schema {
  safeParse: (value: unknown) => { success: boolean };
}

function accepts(schema: Schema, value: unknown): void {
  expect(schema.safeParse(value).success).toBe(true);
}

function refuses(schema: Schema, value: unknown): void {
  expect(schema.safeParse(value).success).toBe(false);
}

/** The object without the keys named. */
function without(value: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

describe('trainingDaySchema', () => {
  it('accepts a day of the calendar, a leap 29th of February included', () => {
    accepts(trainingDaySchema, '2026-12-13');
    accepts(trainingDaySchema, '2028-02-29');
    accepts(trainingDaySchema, '1970-01-01');
  });

  it('refuses a day the calendar does not hold', () => {
    for (const day of ['2026-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10']) {
      refuses(trainingDaySchema, day);
    }
  });

  it('refuses another shape, and a day before 1970', () => {
    for (const day of ['2026-1-01', '13/12/2026', '2026-12-13T10:00', '', '1969-12-31']) {
      refuses(trainingDaySchema, day);
    }
  });
});

describe('trainingTextSchema', () => {
  it('cleans a text like a list: hidden characters removed, line breaks become spaces', () => {
    expect(trainingTextSchema(20).parse('  genou​\ndroit  ')).toBe('genou droit');
  });

  it('counts code points once cleaned, up to the limit', () => {
    accepts(trainingTextSchema(5), 'abcde');
    refuses(trainingTextSchema(5), 'abcdef');
    accepts(trainingTextSchema(2), '\u{1F3C3}\u{1F3C3}');
  });

  it('refuses a text empty once cleaned', () => {
    refuses(trainingTextSchema(5), ' ​\n ');
  });
});

/** A profile the schemas must accept, as the server answers with one. */
function profile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    goal: 'Remise en forme, puis un trail de 25 km',
    goalDay: '2027-06-20',
    level: 'beginner',
    equipment: ['salle', 'haltères 4–12 kg'],
    availability: {
      sessionsPerWeek: 4,
      maxWeekdayMinutes: 60,
      maxWeekendMinutes: 120,
      excludedWeekdays: [5],
    },
    reviewWeekday: 0,
    reviewTime: '19:00',
    updatedAt: AT,
    ...overrides,
  };
}

describe('trainingProfileSchema', () => {
  it('accepts a complete profile', () => {
    expect(trainingProfileSchema.parse(profile())).toEqual(profile());
  });

  it('accepts a goal of 200 code points and no goal day, refuses 201', () => {
    accepts(trainingProfileSchema, profile({ goal: 'a'.repeat(MAX_TRAINING_GOAL_LENGTH) }));
    refuses(trainingProfileSchema, profile({ goal: 'a'.repeat(MAX_TRAINING_GOAL_LENGTH + 1) }));
    accepts(trainingProfileSchema, profile({ goalDay: null }));
  });

  it('refuses a goal day the calendar does not hold', () => {
    refuses(trainingProfileSchema, profile({ goalDay: '2027-02-30' }));
  });

  it('refuses an unknown level', () => {
    refuses(trainingProfileSchema, profile({ level: 'expert' }));
  });

  it('caps the equipment', () => {
    const full = Array.from({ length: MAX_TRAINING_EQUIPMENT }, (_, i) => `objet ${String(i)}`);
    accepts(trainingProfileSchema, profile({ equipment: full }));
    refuses(trainingProfileSchema, profile({ equipment: [...full, 'un de trop'] }));
    accepts(trainingProfileSchema, profile({ equipment: [] }));
    refuses(trainingProfileSchema, profile({ equipment: ['   '] }));
  });

  it('bounds the availability', () => {
    const availability = (change: Record<string, unknown>) =>
      profile({ availability: { ...(profile()['availability'] as object), ...change } });
    accepts(trainingProfileSchema, availability({ sessionsPerWeek: 1 }));
    accepts(trainingProfileSchema, availability({ sessionsPerWeek: MAX_SESSIONS_PER_WEEK }));
    refuses(trainingProfileSchema, availability({ sessionsPerWeek: 0 }));
    refuses(trainingProfileSchema, availability({ sessionsPerWeek: MAX_SESSIONS_PER_WEEK + 1 }));
    refuses(trainingProfileSchema, availability({ sessionsPerWeek: 2.5 }));
    refuses(trainingProfileSchema, availability({ maxWeekdayMinutes: 0 }));
    refuses(trainingProfileSchema, availability({ maxWeekendMinutes: 601 }));
    accepts(trainingProfileSchema, availability({ excludedWeekdays: [] }));
    refuses(trainingProfileSchema, availability({ excludedWeekdays: [7] }));
    refuses(trainingProfileSchema, availability({ excludedWeekdays: [1, 1] }));
    accepts(trainingProfileSchema, availability({ excludedWeekdays: [0, 1, 2, 3, 4, 5] }));
    refuses(trainingProfileSchema, availability({ excludedWeekdays: [0, 1, 2, 3, 4, 5, 6] }));
  });

  it('refuses a review weekday or hour out of range', () => {
    refuses(trainingProfileSchema, profile({ reviewWeekday: 7 }));
    refuses(trainingProfileSchema, profile({ reviewTime: '24:00' }));
    refuses(trainingProfileSchema, profile({ reviewTime: '7:00' }));
  });
});

describe('trainingProfileResponseSchema', () => {
  it('reads no profile yet as null', () => {
    expect(trainingProfileResponseSchema.parse({ profile: null })).toEqual({ profile: null });
  });
});

describe('trainingProfileRequestSchema', () => {
  const body = without(profile(), 'updatedAt', 'reviewWeekday', 'reviewTime');

  it('puts the review on Sunday at 19:00 when not said', () => {
    const parsed = trainingProfileRequestSchema.parse(body);
    expect(parsed.reviewWeekday).toBe(0);
    expect(parsed.reviewTime).toBe('19:00');
  });

  it('defaults the goal day to none and the equipment to nothing', () => {
    const parsed = trainingProfileRequestSchema.parse(without(body, 'goalDay', 'equipment'));
    expect(parsed.goalDay).toBeNull();
    expect(parsed.equipment).toEqual([]);
  });

  it('refuses a profile without goal', () => {
    refuses(trainingProfileRequestSchema, without(body, 'goal'));
  });
});

describe('trainingProfileUpdateRequestSchema', () => {
  it('accepts any one field', () => {
    accepts(trainingProfileUpdateRequestSchema, { goal: 'Courir 10 km' });
    accepts(trainingProfileUpdateRequestSchema, { goalDay: null });
    accepts(trainingProfileUpdateRequestSchema, { reviewTime: '20:30' });
  });

  it('refuses an empty change', () => {
    refuses(trainingProfileUpdateRequestSchema, {});
  });

  it('checks the field it changes', () => {
    refuses(trainingProfileUpdateRequestSchema, { goal: 'a'.repeat(MAX_TRAINING_GOAL_LENGTH + 1) });
    refuses(trainingProfileUpdateRequestSchema, { reviewWeekday: -1 });
  });
});

/** A pain the schemas must accept. */
function pain(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID,
    zone: 'Genou droit, sous la rotule',
    description: 'Gêne sourde',
    since: 'Depuis 6 mois',
    trigger: 'Les escaliers et la descente',
    status: 'active',
    createdAt: AT,
    ...overrides,
  };
}

describe('trainingPainSchema', () => {
  it('accepts a complete pain, and one with its zone alone', () => {
    expect(trainingPainSchema.parse(pain())).toEqual(pain());
    accepts(trainingPainSchema, pain({ description: null, since: null, trigger: null }));
  });

  it('caps the zone at 60 code points', () => {
    accepts(trainingPainSchema, pain({ zone: 'a'.repeat(MAX_TRAINING_PAIN_ZONE_LENGTH) }));
    refuses(trainingPainSchema, pain({ zone: 'a'.repeat(MAX_TRAINING_PAIN_ZONE_LENGTH + 1) }));
    refuses(trainingPainSchema, pain({ zone: '' }));
  });

  it('caps the other texts', () => {
    const long = 'a'.repeat(MAX_TRAINING_NOTE_LENGTH + 1);
    refuses(trainingPainSchema, pain({ description: long }));
    refuses(trainingPainSchema, pain({ since: long }));
    refuses(trainingPainSchema, pain({ trigger: long }));
  });

  it('refuses an unknown status', () => {
    refuses(trainingPainSchema, pain({ status: 'gone' }));
    accepts(trainingPainSchema, pain({ status: 'resolved' }));
  });
});

describe('trainingPainsResponseSchema', () => {
  it('leaves out a damaged pain, keeps the others', () => {
    const parsed = trainingPainsResponseSchema.parse({ pains: [pain(), pain({ status: 'x' })] });
    expect(parsed.pains).toHaveLength(1);
  });
});

describe('trainingPainLogSchema', () => {
  const log = (overrides: Record<string, unknown>) => ({
    id: ID2,
    painId: ID,
    at: AT,
    sessionId: ID3,
    ...overrides,
  });

  it('reads a value from 0 to 10 during a session', () => {
    accepts(trainingPainLogSchema, log({ moment: 'during', value: 0 }));
    accepts(trainingPainLogSchema, log({ moment: 'during', value: 10 }));
    refuses(trainingPainLogSchema, log({ moment: 'during', value: 11 }));
    refuses(trainingPainLogSchema, log({ moment: 'during', value: -1 }));
    refuses(trainingPainLogSchema, log({ moment: 'during', value: 2.5 }));
    refuses(trainingPainLogSchema, log({ moment: 'during', value: 'better' }));
  });

  it('reads better, same or worse the next morning', () => {
    for (const value of ['better', 'same', 'worse']) {
      accepts(trainingPainLogSchema, log({ moment: 'next_morning', value }));
    }
    refuses(trainingPainLogSchema, log({ moment: 'next_morning', value: 3 }));
    refuses(trainingPainLogSchema, log({ moment: 'next_morning', value: 'great' }));
  });

  it('ties a reading during or the next morning to a session', () => {
    refuses(trainingPainLogSchema, log({ moment: 'during', value: 2, sessionId: null }));
    refuses(trainingPainLogSchema, log({ moment: 'next_morning', value: 'same', sessionId: null }));
  });

  it('reads a check from 0 to 10, with or without a session', () => {
    accepts(trainingPainLogSchema, log({ moment: 'check', value: 4, sessionId: null }));
    accepts(trainingPainLogSchema, log({ moment: 'check', value: 4 }));
    refuses(trainingPainLogSchema, log({ moment: 'check', value: 'worse', sessionId: null }));
  });

  it('refuses an unknown moment', () => {
    refuses(trainingPainLogSchema, log({ moment: 'evening', value: 2 }));
  });
});

describe('trainingPainHistoryResponseSchema', () => {
  it('leaves out a damaged reading', () => {
    const parsed = trainingPainHistoryResponseSchema.parse({
      pain: pain(),
      logs: [
        { id: ID2, painId: ID, at: AT, sessionId: null, moment: 'check', value: 3 },
        { id: ID2, painId: ID, at: AT, sessionId: null, moment: 'check', value: 30 },
      ],
    });
    expect(parsed.logs).toHaveLength(1);
  });
});

/** A program the schemas must accept. */
function program(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID,
    title: 'Remise en forme → trail 25 km',
    goal: 'Courir un trail de 25 km',
    startDay: '2026-12-07',
    weeks: 12,
    phases: [
      { name: 'Reprise', startWeek: 1, endWeek: 3 },
      { name: 'Développement', startWeek: 4, endWeek: 10 },
      { name: 'Affûtage', startWeek: 11, endWeek: 12 },
    ],
    status: 'active',
    ...overrides,
  };
}

describe('trainingProgramSchema', () => {
  it('accepts a complete program', () => {
    expect(trainingProgramSchema.parse(program())).toEqual(program());
  });

  it('bounds the number of weeks', () => {
    accepts(
      trainingProgramSchema,
      program({ weeks: 1, phases: [{ name: 'Reprise', startWeek: 1, endWeek: 1 }] }),
    );
    accepts(
      trainingProgramSchema,
      program({
        weeks: MAX_TRAINING_PROGRAM_WEEKS,
        phases: [{ name: 'Tout', startWeek: 1, endWeek: MAX_TRAINING_PROGRAM_WEEKS }],
      }),
    );
    refuses(trainingProgramSchema, program({ weeks: 0 }));
    refuses(trainingProgramSchema, program({ weeks: MAX_TRAINING_PROGRAM_WEEKS + 1 }));
  });

  it('wants one phase at least, and caps them', () => {
    refuses(trainingProgramSchema, program({ phases: [] }));
    const many = Array.from({ length: MAX_TRAINING_PHASES + 1 }, (_, i) => ({
      name: `P${String(i)}`,
      startWeek: i + 1,
      endWeek: i + 1,
    }));
    refuses(trainingProgramSchema, program({ weeks: 52, phases: many }));
    accepts(trainingProgramSchema, program({ weeks: 52, phases: many.slice(1) }));
  });

  it('refuses a phase that ends before it starts, or past the last week', () => {
    refuses(trainingProgramSchema, program({ phases: [{ name: 'A', startWeek: 3, endWeek: 2 }] }));
    refuses(trainingProgramSchema, program({ phases: [{ name: 'A', startWeek: 1, endWeek: 13 }] }));
  });

  it('refuses phases out of order or overlapping', () => {
    refuses(
      trainingProgramSchema,
      program({
        phases: [
          { name: 'A', startWeek: 1, endWeek: 4 },
          { name: 'B', startWeek: 4, endWeek: 12 },
        ],
      }),
    );
    refuses(
      trainingProgramSchema,
      program({
        phases: [
          { name: 'B', startWeek: 5, endWeek: 12 },
          { name: 'A', startWeek: 1, endWeek: 4 },
        ],
      }),
    );
  });

  it('caps the title and the goal', () => {
    refuses(trainingProgramSchema, program({ title: 'a'.repeat(MAX_TRAINING_TITLE_LENGTH + 1) }));
    refuses(trainingProgramSchema, program({ goal: 'a'.repeat(MAX_TRAINING_GOAL_LENGTH + 1) }));
  });

  it('refuses an unknown status or a start day the calendar does not hold', () => {
    refuses(trainingProgramSchema, program({ status: 'paused' }));
    refuses(trainingProgramSchema, program({ startDay: '2026-02-30' }));
  });

  it('keeps 20 archived programs at most', () => {
    expect(MAX_ARCHIVED_TRAINING_PROGRAMS).toBe(20);
  });
});

/** A run block the schemas must accept. */
function block(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: '1 min vite, 1 min trot',
    durationSeconds: 120,
    distanceMeters: null,
    repetitions: 10,
    paceMinSecondsPerKm: 320,
    paceMaxSecondsPerKm: 340,
    expectedFeeling: 'Dur mais contrôlé, 7/10',
    ...overrides,
  };
}

describe('trainingRunBlockSchema', () => {
  it('accepts a block by duration and a block by distance', () => {
    expect(trainingRunBlockSchema.parse(block())).toEqual(block());
    accepts(trainingRunBlockSchema, block({ durationSeconds: null, distanceMeters: 400 }));
  });

  it('wants a duration or a distance, not both nor neither', () => {
    refuses(trainingRunBlockSchema, block({ durationSeconds: null, distanceMeters: null }));
    refuses(trainingRunBlockSchema, block({ durationSeconds: 60, distanceMeters: 400 }));
  });

  it('accepts one pace for both bounds, refuses a minimum above the maximum', () => {
    accepts(trainingRunBlockSchema, block({ paceMinSecondsPerKm: 420, paceMaxSecondsPerKm: 420 }));
    refuses(trainingRunBlockSchema, block({ paceMinSecondsPerKm: 341, paceMaxSecondsPerKm: 340 }));
  });

  it('bounds the paces', () => {
    accepts(
      trainingRunBlockSchema,
      block({
        paceMinSecondsPerKm: MIN_RUN_PACE_SECONDS_PER_KM,
        paceMaxSecondsPerKm: MAX_RUN_PACE_SECONDS_PER_KM,
      }),
    );
    refuses(
      trainingRunBlockSchema,
      block({ paceMinSecondsPerKm: MIN_RUN_PACE_SECONDS_PER_KM - 1 }),
    );
    refuses(
      trainingRunBlockSchema,
      block({ paceMaxSecondsPerKm: MAX_RUN_PACE_SECONDS_PER_KM + 1 }),
    );
    refuses(trainingRunBlockSchema, block({ paceMinSecondsPerKm: 320.5 }));
  });

  it('bounds the repetitions, absent being one', () => {
    accepts(trainingRunBlockSchema, block({ repetitions: null }));
    refuses(trainingRunBlockSchema, block({ repetitions: 0 }));
    refuses(trainingRunBlockSchema, block({ repetitions: 51 }));
  });

  it('refuses a duration or distance of nothing', () => {
    refuses(trainingRunBlockSchema, block({ durationSeconds: 0 }));
    refuses(trainingRunBlockSchema, block({ durationSeconds: null, distanceMeters: 0 }));
  });
});

/** A session the schemas must accept. */
function session(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID,
    programId: ID2,
    weekNumber: 3,
    day: '2026-12-18',
    time: '18:30',
    type: 'run',
    title: 'Fractionné court',
    plannedMinutes: 45,
    why: 'Réveiller la vitesse sans trop de fatigue.',
    status: 'planned',
    originalDay: null,
    calendarEventId: null,
    runBlocks: [block()],
    updatedAt: AT,
    ...overrides,
  };
}

describe('trainingSessionSchema', () => {
  it('accepts a run with its blocks, and a gym session without any', () => {
    expect(trainingSessionSchema.parse(session())).toEqual(session());
    accepts(trainingSessionSchema, session({ type: 'gym', runBlocks: [] }));
    accepts(trainingSessionSchema, session({ type: 'home', runBlocks: [], time: null }));
    accepts(trainingSessionSchema, session({ type: 'trail' }));
  });

  it('refuses run blocks on a session that is not a run', () => {
    refuses(trainingSessionSchema, session({ type: 'gym' }));
    refuses(trainingSessionSchema, session({ type: 'home' }));
  });

  it('caps the run blocks', () => {
    const blocks = Array.from({ length: MAX_RUN_BLOCKS_PER_SESSION }, () => block());
    accepts(trainingSessionSchema, session({ runBlocks: blocks }));
    refuses(trainingSessionSchema, session({ runBlocks: [...blocks, block()] }));
  });

  it('refuses an unknown type or status', () => {
    refuses(trainingSessionSchema, session({ type: 'swim' }));
    refuses(trainingSessionSchema, session({ status: 'moved' }));
    accepts(trainingSessionSchema, session({ status: 'done' }));
    accepts(trainingSessionSchema, session({ status: 'skipped' }));
  });

  it('keeps the day of origin of a moved session, a real day', () => {
    accepts(trainingSessionSchema, session({ originalDay: '2026-12-17' }));
    refuses(trainingSessionSchema, session({ originalDay: '2026-11-31' }));
    refuses(trainingSessionSchema, session({ day: '2026-11-31' }));
  });

  it('refuses an hour out of range', () => {
    refuses(trainingSessionSchema, session({ time: '18:60' }));
  });

  it('bounds the week number and the planned minutes', () => {
    refuses(trainingSessionSchema, session({ weekNumber: 0 }));
    refuses(trainingSessionSchema, session({ weekNumber: MAX_TRAINING_PROGRAM_WEEKS + 1 }));
    refuses(trainingSessionSchema, session({ plannedMinutes: 0 }));
    refuses(trainingSessionSchema, session({ plannedMinutes: 601 }));
    accepts(trainingSessionSchema, session({ plannedMinutes: 600 }));
  });

  it('caps the title and the why', () => {
    refuses(trainingSessionSchema, session({ title: 'a'.repeat(MAX_TRAINING_TITLE_LENGTH + 1) }));
    refuses(trainingSessionSchema, session({ why: 'a'.repeat(MAX_TRAINING_NOTE_LENGTH + 1) }));
    accepts(trainingSessionSchema, session({ why: null }));
  });

  it('caps the calendar event id', () => {
    accepts(trainingSessionSchema, session({ calendarEventId: 'abc123' }));
    refuses(trainingSessionSchema, session({ calendarEventId: '' }));
    refuses(trainingSessionSchema, session({ calendarEventId: 'a'.repeat(1025) }));
  });
});

/** An exercise of a session the schemas must accept. */
function sessionExercise(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID3,
    sessionId: ID,
    position: 0,
    exerciseId: ID2,
    name: 'Squat avec haltères',
    sets: 3,
    reps: 10,
    durationSeconds: null,
    loadKg: 16,
    restSeconds: 90,
    painTip: 'Descends seulement jusqu’où ça reste sous 3/10.',
    ...overrides,
  };
}

describe('trainingSessionExerciseSchema', () => {
  it('accepts an exercise of the catalog and a free one', () => {
    expect(trainingSessionExerciseSchema.parse(sessionExercise())).toEqual(sessionExercise());
    accepts(
      trainingSessionExerciseSchema,
      sessionExercise({ exerciseId: null, loadKg: null, painTip: null }),
    );
  });

  it('wants repetitions or a duration per set, not both nor neither', () => {
    accepts(trainingSessionExerciseSchema, sessionExercise({ reps: null, durationSeconds: 45 }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ reps: null, durationSeconds: null }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ reps: 10, durationSeconds: 45 }));
  });

  it('caps the sets at 20 per exercise', () => {
    accepts(trainingSessionExerciseSchema, sessionExercise({ sets: MAX_SETS_PER_EXERCISE }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ sets: MAX_SETS_PER_EXERCISE + 1 }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ sets: 0 }));
  });

  it('bounds the position within a session', () => {
    accepts(
      trainingSessionExerciseSchema,
      sessionExercise({ position: MAX_EXERCISES_PER_SESSION - 1 }),
    );
    refuses(
      trainingSessionExerciseSchema,
      sessionExercise({ position: MAX_EXERCISES_PER_SESSION }),
    );
    refuses(trainingSessionExerciseSchema, sessionExercise({ position: -1 }));
  });

  it('bounds the load and the rest', () => {
    accepts(trainingSessionExerciseSchema, sessionExercise({ loadKg: 0 }));
    accepts(trainingSessionExerciseSchema, sessionExercise({ loadKg: 12.5 }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ loadKg: -1 }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ loadKg: 501 }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ loadKg: Number.NaN }));
    accepts(trainingSessionExerciseSchema, sessionExercise({ restSeconds: 0 }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ restSeconds: 901 }));
  });

  it('cleans and caps the name and the tip', () => {
    expect(trainingSessionExerciseSchema.parse(sessionExercise({ name: ' Squat​ ' })).name).toBe(
      'Squat',
    );
    refuses(
      trainingSessionExerciseSchema,
      sessionExercise({ name: 'a'.repeat(MAX_TRAINING_TITLE_LENGTH + 1) }),
    );
    refuses(
      trainingSessionExerciseSchema,
      sessionExercise({ painTip: 'a'.repeat(MAX_TRAINING_NOTE_LENGTH + 1) }),
    );
  });
});

describe('trainingSessionDetailSchema', () => {
  it('reads a session with its exercises, 20 at most', () => {
    const exercises = Array.from({ length: MAX_EXERCISES_PER_SESSION }, (_, i) =>
      sessionExercise({ position: i }),
    );
    accepts(trainingSessionDetailSchema, {
      ...session({ type: 'gym', runBlocks: [] }),
      exercises,
    });
    refuses(trainingSessionDetailSchema, {
      ...session({ type: 'gym', runBlocks: [] }),
      exercises: [...exercises, sessionExercise()],
    });
  });
});

describe('trainingWeekResponseSchema', () => {
  it('reads the program and a week of 14 sessions at most', () => {
    const sessions = Array.from({ length: MAX_SESSIONS_PER_WEEK }, () => ({
      ...session(),
      exercises: [],
    }));
    accepts(trainingWeekResponseSchema, { program: program(), weekNumber: 3, sessions });
    refuses(trainingWeekResponseSchema, {
      program: program(),
      weekNumber: 3,
      sessions: [...sessions, { ...session(), exercises: [] }],
    });
  });
});

describe('trainingSetLogSchema', () => {
  const setLog = (overrides: Record<string, unknown> = {}) => ({
    id: ID,
    sessionExerciseId: ID2,
    setNumber: 1,
    reps: 10,
    loadKg: 16,
    durationSeconds: null,
    at: AT,
    ...overrides,
  });

  it('accepts a set by repetitions or by duration', () => {
    accepts(trainingSetLogSchema, setLog());
    accepts(trainingSetLogSchema, setLog({ reps: null, durationSeconds: 45, loadKg: null }));
  });

  it('wants repetitions or a duration', () => {
    refuses(trainingSetLogSchema, setLog({ reps: null, durationSeconds: null }));
  });

  it('bounds the set number at 20', () => {
    accepts(trainingSetLogSchema, setLog({ setNumber: MAX_SETS_PER_EXERCISE }));
    refuses(trainingSetLogSchema, setLog({ setNumber: MAX_SETS_PER_EXERCISE + 1 }));
    refuses(trainingSetLogSchema, setLog({ setNumber: 0 }));
  });

  it('accepts zero repetitions, a set failed, but no negative', () => {
    accepts(trainingSetLogSchema, setLog({ reps: 0 }));
    refuses(trainingSetLogSchema, setLog({ reps: -1 }));
  });
});

describe('trainingSetLogRequestSchema', () => {
  it('takes the set done, its load optional', () => {
    expect(
      trainingSetLogRequestSchema.parse({ sessionExerciseId: ID, setNumber: 2, reps: 8 }),
    ).toEqual({
      sessionExerciseId: ID,
      setNumber: 2,
      reps: 8,
      loadKg: null,
      durationSeconds: null,
    });
  });

  it('refuses a set without repetitions nor duration', () => {
    refuses(trainingSetLogRequestSchema, { sessionExerciseId: ID, setNumber: 2 });
  });
});

describe('trainingRunLogSchema', () => {
  const runLog = (overrides: Record<string, unknown> = {}) => ({
    sessionId: ID,
    distanceMeters: 7400,
    durationSeconds: 2780,
    elevationGainMeters: 40,
    intervalsDone: 10,
    note: 'Genou ok',
    ...overrides,
  });

  it('accepts a complete run and one with its duration alone', () => {
    accepts(trainingRunLogSchema, runLog());
    accepts(
      trainingRunLogSchema,
      runLog({ distanceMeters: null, elevationGainMeters: null, intervalsDone: null, note: null }),
    );
  });

  it('wants a duration', () => {
    refuses(trainingRunLogSchema, runLog({ durationSeconds: null }));
    refuses(trainingRunLogSchema, runLog({ durationSeconds: 0 }));
  });

  it('bounds the figures', () => {
    refuses(trainingRunLogSchema, runLog({ distanceMeters: 0 }));
    refuses(trainingRunLogSchema, runLog({ distanceMeters: 300_001 }));
    refuses(trainingRunLogSchema, runLog({ durationSeconds: 172_801 }));
    accepts(trainingRunLogSchema, runLog({ elevationGainMeters: 0 }));
    refuses(trainingRunLogSchema, runLog({ elevationGainMeters: -1 }));
    refuses(trainingRunLogSchema, runLog({ intervalsDone: -1 }));
    refuses(trainingRunLogSchema, runLog({ note: 'a'.repeat(MAX_TRAINING_NOTE_LENGTH + 1) }));
  });
});

describe('trainingRunLogRequestSchema', () => {
  it('takes the run noted, its duration alone required', () => {
    expect(trainingRunLogRequestSchema.parse({ durationSeconds: 2780 })).toEqual({
      distanceMeters: null,
      durationSeconds: 2780,
      elevationGainMeters: null,
      intervalsDone: null,
      note: null,
    });
    refuses(trainingRunLogRequestSchema, {});
  });
});

describe('trainingFeedbackSchema', () => {
  const feedback = (overrides: Record<string, unknown> = {}) => ({
    sessionId: ID,
    difficulty: 7,
    form: 'normal',
    note: null,
    at: AT,
    ...overrides,
  });

  it('bounds the difficulty from 1 to 10', () => {
    accepts(trainingFeedbackSchema, feedback({ difficulty: 1 }));
    accepts(trainingFeedbackSchema, feedback({ difficulty: 10 }));
    refuses(trainingFeedbackSchema, feedback({ difficulty: 0 }));
    refuses(trainingFeedbackSchema, feedback({ difficulty: 11 }));
  });

  it('knows three forms', () => {
    for (const form of ['tired', 'normal', 'fresh'])
      accepts(trainingFeedbackSchema, feedback({ form }));
    refuses(trainingFeedbackSchema, feedback({ form: 'sick' }));
  });
});

describe('trainingFeedbackRequestSchema', () => {
  it('takes the feedback with the pains during the session', () => {
    expect(
      trainingFeedbackRequestSchema.parse({
        difficulty: 7,
        form: 'fresh',
        pains: [{ painId: ID, value: 2 }],
      }),
    ).toEqual({ difficulty: 7, form: 'fresh', note: null, pains: [{ painId: ID, value: 2 }] });
  });

  it('takes no pain by default', () => {
    expect(trainingFeedbackRequestSchema.parse({ difficulty: 5, form: 'tired' }).pains).toEqual([]);
  });

  it('refuses the same pain twice, a value out of range, more pains than tracked', () => {
    refuses(trainingFeedbackRequestSchema, {
      difficulty: 5,
      form: 'tired',
      pains: [
        { painId: ID, value: 2 },
        { painId: ID, value: 3 },
      ],
    });
    refuses(trainingFeedbackRequestSchema, {
      difficulty: 5,
      form: 'tired',
      pains: [{ painId: ID, value: 11 }],
    });
    const many = Array.from({ length: MAX_TRAINING_PAINS + 1 }, (_, i) => ({
      painId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      value: 1,
    }));
    refuses(trainingFeedbackRequestSchema, { difficulty: 5, form: 'tired', pains: many });
    accepts(trainingFeedbackRequestSchema, {
      difficulty: 5,
      form: 'tired',
      pains: many.slice(1),
    });
  });
});

describe('trainingPainCreateRequestSchema', () => {
  it('takes a zone, the rest optional', () => {
    expect(trainingPainCreateRequestSchema.parse({ zone: 'Bas du dos' })).toEqual({
      zone: 'Bas du dos',
      description: null,
      since: null,
      trigger: null,
    });
  });

  it('refuses a pain without zone, or one too long', () => {
    refuses(trainingPainCreateRequestSchema, {});
    refuses(trainingPainCreateRequestSchema, {
      zone: 'a'.repeat(MAX_TRAINING_PAIN_ZONE_LENGTH + 1),
    });
  });
});

describe('trainingPainUpdateRequestSchema', () => {
  it('changes any field, closes the pain with its status', () => {
    accepts(trainingPainUpdateRequestSchema, { zone: 'Genou gauche' });
    accepts(trainingPainUpdateRequestSchema, { trigger: null });
    accepts(trainingPainUpdateRequestSchema, { status: 'resolved' });
  });

  it('refuses an empty change and an unknown status', () => {
    refuses(trainingPainUpdateRequestSchema, {});
    refuses(trainingPainUpdateRequestSchema, { status: 'gone' });
  });
});

describe('trainingSessionRescheduleRequestSchema', () => {
  it('moves a session to a day, its hour optional', () => {
    accepts(trainingSessionRescheduleRequestSchema, { action: 'move', day: '2026-12-17' });
    accepts(trainingSessionRescheduleRequestSchema, {
      action: 'move',
      day: '2026-12-17',
      time: '18:30',
    });
  });

  it('postpones or skips a session without anything else', () => {
    accepts(trainingSessionRescheduleRequestSchema, { action: 'postpone' });
    accepts(trainingSessionRescheduleRequestSchema, { action: 'skip' });
  });

  it('refuses a move without a real day, and an unknown action', () => {
    refuses(trainingSessionRescheduleRequestSchema, { action: 'move' });
    refuses(trainingSessionRescheduleRequestSchema, { action: 'move', day: '2026-02-30' });
    refuses(trainingSessionRescheduleRequestSchema, {
      action: 'move',
      day: '2026-12-17',
      time: '25:00',
    });
    refuses(trainingSessionRescheduleRequestSchema, { action: 'cancel' });
  });
});

describe('trainingNextMorningRequestSchema', () => {
  it('takes the answer of the notification for a pain and a session', () => {
    for (const value of ['better', 'same', 'worse']) {
      accepts(trainingNextMorningRequestSchema, { painId: ID, sessionId: ID2, value });
    }
  });

  it('refuses another answer or a missing session', () => {
    refuses(trainingNextMorningRequestSchema, { painId: ID, sessionId: ID2, value: 3 });
    refuses(trainingNextMorningRequestSchema, { painId: ID, value: 'same' });
  });
});

/** An entry of the catalog the schemas must accept. */
function exercise(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID,
    slug: 'dumbbell-squat',
    name: 'Squat avec haltères',
    translated: true,
    steps: ['Debout, un haltère dans chaque main.', 'Descends en gardant le dos droit.'],
    mistakes: ['Les genoux qui rentrent vers l’intérieur.'],
    primaryMuscles: ['quadriceps'],
    secondaryMuscles: ['fessiers'],
    equipment: ['haltères'],
    level: 'beginner',
    images: { start: 'exercises/dumbbell-squat-0.svg', end: 'exercises/dumbbell-squat-1.svg' },
    source: 'everkinetic',
    license: 'CC BY-SA 4.0',
    ...overrides,
  };
}

describe('exerciseSchema', () => {
  it('accepts an entry of Everkinetic, and one Murphy added without images', () => {
    expect(exerciseSchema.parse(exercise())).toEqual(exercise());
    accepts(
      exerciseSchema,
      exercise({
        source: 'murphy',
        images: null,
        license: null,
        level: null,
        slug: 'chaise-murale',
      }),
    );
  });

  it('wants the license of an entry of Everkinetic', () => {
    refuses(exerciseSchema, exercise({ license: null }));
  });

  it('refuses images on an entry Murphy added', () => {
    refuses(exerciseSchema, exercise({ source: 'murphy', license: null }));
  });

  it('refuses a slug that is not lowercase words joined by dashes', () => {
    for (const slug of ['Dumbbell-Squat', 'dumbbell squat', '-squat', 'squat-', '../x', '']) {
      refuses(exerciseSchema, exercise({ slug }));
    }
  });

  it('refuses an image path that climbs or is not an SVG', () => {
    for (const start of ['../secret.svg', '/etc/x.svg', 'exercises/x.png', 'a//b.svg', '']) {
      refuses(exerciseSchema, exercise({ images: { start, end: 'exercises/x.svg' } }));
    }
  });

  it('caps the steps, the mistakes and the muscles', () => {
    refuses(exerciseSchema, exercise({ steps: Array.from({ length: 21 }, () => 'Pas') }));
    refuses(exerciseSchema, exercise({ mistakes: Array.from({ length: 11 }, () => 'Faute') }));
    refuses(exerciseSchema, exercise({ primaryMuscles: Array.from({ length: 11 }, () => 'm') }));
    refuses(exerciseSchema, exercise({ steps: ['a'.repeat(MAX_TRAINING_NOTE_LENGTH + 1)] }));
  });

  it('refuses an unknown source', () => {
    refuses(exerciseSchema, exercise({ source: 'web' }));
  });
});
