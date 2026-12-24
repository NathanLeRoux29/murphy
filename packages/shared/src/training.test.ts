import { describe, expect, it } from 'vitest';
import { MAX_PROGRAM_WEEK_DAYS } from './days';
import {
  MAX_EXERCISES_PER_SESSION,
  MAX_SESSIONS_PER_DAY,
  MAX_SESSIONS_PER_WEEK,
  MAX_SESSIONS_READ_PER_WEEK,
  MAX_SETS_PER_EXERCISE,
  MAX_TRAINING_EQUIPMENT,
  MAX_TRAINING_EXERCISE_STEP_LENGTH,
  MAX_TRAINING_GOAL_LENGTH,
  MAX_TRAINING_NOTE_LENGTH,
  MAX_TRAINING_PAINS,
  MAX_TRAINING_PAIN_ZONE_LENGTH,
  MAX_TRAINING_PHASES,
  MAX_TRAINING_PHASE_FOCUS_LENGTH,
  MAX_TRAINING_PROGRAM_WEEKS,
  MAX_TRAINING_TITLE_LENGTH,
  MAX_RUN_BLOCKS_PER_SESSION,
  MAX_RUN_PACE_SECONDS_PER_KM,
  MIN_RUN_PACE_SECONDS_PER_KM,
  trainingActiveProgramResponseSchema,
  trainingExerciseProgressResponseSchema,
  trainingExerciseSchema,
  trainingExerciseSearchQuerySchema,
  trainingExerciseSearchResponseSchema,
  trainingFeedbackRequestSchema,
  trainingFeedbackSchema,
  trainingHistoryResponseSchema,
  trainingLoadKgSchema,
  trainingNewPhaseSchema,
  trainingNextMorningRequestSchema,
  trainingPainCreateRequestSchema,
  trainingPainHistoryResponseSchema,
  trainingPainLogSchema,
  trainingPainSchema,
  trainingPainUpdateRequestSchema,
  trainingPainsResponseSchema,
  trainingPhaseSchema,
  trainingProfileRequestSchema,
  trainingProfileResponseSchema,
  trainingProfileSchema,
  trainingProfileUpdateRequestSchema,
  trainingProgramSchema,
  trainingProgressResponseSchema,
  trainingRunBlockSchema,
  trainingRunLogRequestSchema,
  trainingRunLogSchema,
  trainingSessionDetailSchema,
  trainingSessionExerciseSchema,
  trainingSessionRescheduleRequestSchema,
  trainingSessionSchema,
  trainingSetLogRequestSchema,
  trainingSetLogSchema,
  trainingTitleSchema,
  trainingWeekResponseSchema,
} from './training';

const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';
const ID3 = '00000000-0000-4000-8000-000000000003';
const ID4 = '00000000-0000-4000-8000-000000000004';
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

/** A uuid numbered `n`. */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('trainingTitleSchema', () => {
  it('cleans a title and caps it', () => {
    expect(trainingTitleSchema.parse('  Squat\u200B avec\nhaltères ')).toBe('Squat avec haltères');
    accepts(trainingTitleSchema, 'a'.repeat(MAX_TRAINING_TITLE_LENGTH));
    refuses(trainingTitleSchema, 'a'.repeat(MAX_TRAINING_TITLE_LENGTH + 1));
  });
});

describe('trainingLoadKgSchema', () => {
  it('takes a load by steps of 0.05 kg', () => {
    for (const load of [0, 0.05, 1.25, 12.5, 12.55, 0.1 + 0.2, 500]) {
      accepts(trainingLoadKgSchema, load);
    }
  });

  it('refuses a finer load, a negative one, one too heavy, and NaN', () => {
    for (const load of [12.51, 0.001, -0.05, 500.05, Number.NaN, Number.POSITIVE_INFINITY]) {
      refuses(trainingLoadKgSchema, load);
    }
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

  it('refuses a goal day the calendar does not hold, or past 2100', () => {
    refuses(trainingProfileSchema, profile({ goalDay: '2027-02-30' }));
    refuses(trainingProfileSchema, profile({ goalDay: '2101-01-01' }));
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
    accepts(
      trainingProfileSchema,
      availability({ sessionsPerWeek: MAX_SESSIONS_PER_WEEK, excludedWeekdays: [] }),
    );
    refuses(trainingProfileSchema, availability({ sessionsPerWeek: 0 }));
    refuses(trainingProfileSchema, availability({ sessionsPerWeek: MAX_SESSIONS_PER_WEEK + 1 }));
    refuses(trainingProfileSchema, availability({ sessionsPerWeek: 2.5 }));
    refuses(trainingProfileSchema, availability({ maxWeekdayMinutes: 0 }));
    refuses(trainingProfileSchema, availability({ maxWeekendMinutes: 601 }));
    accepts(trainingProfileSchema, availability({ excludedWeekdays: [] }));
    refuses(trainingProfileSchema, availability({ excludedWeekdays: [7] }));
    refuses(trainingProfileSchema, availability({ excludedWeekdays: [1, 1] }));
  });

  it('leaves one day free at least, and two sessions a day at most on the days left', () => {
    const availability = (sessionsPerWeek: number, excludedWeekdays: number[]) =>
      profile({
        availability: {
          ...(profile()['availability'] as object),
          sessionsPerWeek,
          excludedWeekdays,
        },
      });
    accepts(trainingProfileSchema, availability(2, [0, 1, 2, 3, 4, 5]));
    refuses(trainingProfileSchema, availability(3, [0, 1, 2, 3, 4, 5]));
    refuses(trainingProfileSchema, availability(1, [0, 1, 2, 3, 4, 5, 6]));
    accepts(trainingProfileSchema, availability(12, [5]));
    refuses(trainingProfileSchema, availability(13, [5]));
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
    refuses(trainingProfileUpdateRequestSchema, {
      availability: {
        sessionsPerWeek: 5,
        maxWeekdayMinutes: 60,
        maxWeekendMinutes: 60,
        excludedWeekdays: [0, 1, 2, 3, 4],
      },
    });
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

  it('reads an empty or blank facultative text as none', () => {
    const parsed = trainingPainSchema.parse(
      pain({ description: '', since: '  ', trigger: '\u200B' }),
    );
    expect(parsed.description).toBeNull();
    expect(parsed.since).toBeNull();
    expect(parsed.trigger).toBeNull();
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

/** The phases of `program()`, each with what it works on. */
const DESCRIBED_PHASES = [
  { name: 'Reprise', startWeek: 1, endWeek: 3, focus: 'Courir sans douleur, 3 fois par semaine.' },
  {
    name: 'Développement',
    startWeek: 4,
    endWeek: 10,
    focus: 'Monter le volume de 10 % par semaine.',
  },
  { name: 'Affûtage', startWeek: 11, endWeek: 12, focus: 'Baisser le volume, garder l’intensité.' },
];

describe('trainingPhaseSchema', () => {
  it('reads a phase without what it works on (a program before #470) with focus null', () => {
    expect(trainingPhaseSchema.parse({ name: 'Reprise', startWeek: 1, endWeek: 3 })).toEqual({
      name: 'Reprise',
      startWeek: 1,
      endWeek: 3,
      focus: null,
    });
  });

  it('keeps what a phase works on, one cleaned line of 160 characters at most', () => {
    const phase = { name: 'Reprise', startWeek: 1, endWeek: 3 };
    expect(trainingPhaseSchema.parse({ ...phase, focus: '  Courir\nsans douleur  ' })).toEqual({
      ...phase,
      focus: 'Courir sans douleur',
    });
    expect(MAX_TRAINING_PHASE_FOCUS_LENGTH).toBe(160);
    accepts(trainingPhaseSchema, { ...phase, focus: 'a'.repeat(MAX_TRAINING_PHASE_FOCUS_LENGTH) });
    refuses(trainingPhaseSchema, {
      ...phase,
      focus: 'a'.repeat(MAX_TRAINING_PHASE_FOCUS_LENGTH + 1),
    });
  });
});

describe('trainingNewPhaseSchema', () => {
  const phase = { name: 'Reprise', startWeek: 1, endWeek: 3 };

  it('wants what a new phase works on', () => {
    expect(trainingNewPhaseSchema.parse({ ...phase, focus: 'Courir sans douleur.' })).toEqual({
      ...phase,
      focus: 'Courir sans douleur.',
    });
    refuses(trainingNewPhaseSchema, phase);
    refuses(trainingNewPhaseSchema, { ...phase, focus: null });
    refuses(trainingNewPhaseSchema, { ...phase, focus: ' \u200B ' });
    refuses(trainingNewPhaseSchema, {
      ...phase,
      focus: 'a'.repeat(MAX_TRAINING_PHASE_FOCUS_LENGTH + 1),
    });
  });

  it('still refuses a phase that ends before it starts', () => {
    refuses(trainingNewPhaseSchema, { ...phase, startWeek: 3, endWeek: 2, focus: 'Courir.' });
  });
});

describe('trainingProgramSchema', () => {
  it('accepts a complete program', () => {
    const complete = program({ phases: DESCRIBED_PHASES });
    expect(trainingProgramSchema.parse(complete)).toEqual(complete);
  });

  it('reads the phases of a program before #470 with focus null', () => {
    const parsed = trainingProgramSchema.parse(program());
    expect(parsed.phases.map((phase) => phase.focus)).toEqual([null, null, null]);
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
    refuses(trainingSessionExerciseSchema, sessionExercise({ loadKg: 12.51 }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ loadKg: -1 }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ loadKg: 501 }));
    accepts(trainingSessionExerciseSchema, sessionExercise({ restSeconds: 0 }));
    refuses(trainingSessionExerciseSchema, sessionExercise({ restSeconds: 901 }));
  });

  it('cleans and caps the name and the tip', () => {
    expect(
      trainingSessionExerciseSchema.parse(sessionExercise({ name: ' Squat\u200B ' })).name,
    ).toBe('Squat');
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

/** A gym session in detail: its exercises, nothing done yet. */
function detail(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...session({ type: 'gym', runBlocks: [] }),
    exercises: [sessionExercise()],
    setLogs: [],
    runLog: null,
    feedback: null,
    painsDuring: [],
    ...overrides,
  };
}

const setLog = (overrides: Record<string, unknown> = {}) => ({
  id: ID4,
  sessionExerciseId: ID3,
  setNumber: 1,
  reps: 10,
  loadKg: 16,
  durationSeconds: null,
  at: AT,
  ...overrides,
});

const runLog = (overrides: Record<string, unknown> = {}) => ({
  sessionId: ID,
  distanceMeters: 7400,
  durationSeconds: 2780,
  elevationGainMeters: 40,
  intervalsDone: 10,
  note: 'Genou ok',
  ...overrides,
});

const feedback = (overrides: Record<string, unknown> = {}) => ({
  sessionId: ID,
  difficulty: 7,
  form: 'normal',
  note: null,
  at: AT,
  ...overrides,
});

describe('trainingSessionDetailSchema', () => {
  it('reads a session with its exercises, 20 at most', () => {
    const exercises = Array.from({ length: MAX_EXERCISES_PER_SESSION }, (_, i) =>
      sessionExercise({ id: uuid(100 + i), position: i }),
    );
    accepts(trainingSessionDetailSchema, detail({ exercises }));
    refuses(
      trainingSessionDetailSchema,
      detail({ exercises: [...exercises, sessionExercise({ id: uuid(99), position: 0 })] }),
    );
  });

  it('refuses two exercises at the same position', () => {
    refuses(
      trainingSessionDetailSchema,
      detail({ exercises: [sessionExercise(), sessionExercise({ id: ID4 })] }),
    );
  });

  it('refuses an exercise of another session', () => {
    refuses(
      trainingSessionDetailSchema,
      detail({ exercises: [sessionExercise({ sessionId: ID2 })] }),
    );
  });

  it('reads the sets done, the feeling, and none of a run on a gym session', () => {
    accepts(
      trainingSessionDetailSchema,
      detail({ status: 'done', setLogs: [setLog()], feedback: feedback() }),
    );
    refuses(trainingSessionDetailSchema, detail({ runLog: runLog() }));
  });

  it('refuses a set done of an exercise the session does not hold', () => {
    refuses(trainingSessionDetailSchema, detail({ setLogs: [setLog({ sessionExerciseId: ID2 })] }));
  });

  it('reads the run noted of a run', () => {
    accepts(
      trainingSessionDetailSchema,
      detail({ ...session(), exercises: [], runLog: runLog(), feedback: feedback() }),
    );
  });

  it('reads the pains during the session, each pain once', () => {
    accepts(
      trainingSessionDetailSchema,
      detail({ status: 'done', feedback: feedback(), painsDuring: [{ painId: ID4, value: 3 }] }),
    );
    refuses(
      trainingSessionDetailSchema,
      detail({
        painsDuring: [
          { painId: ID4, value: 3 },
          { painId: ID4, value: 2 },
        ],
      }),
    );
    refuses(trainingSessionDetailSchema, detail({ painsDuring: [{ painId: ID4, value: 11 }] }));
    refuses(trainingSessionDetailSchema, without(detail(), 'painsDuring'));
  });

  it('refuses a run or a feeling of another session', () => {
    refuses(
      trainingSessionDetailSchema,
      detail({ ...session(), exercises: [], runLog: runLog({ sessionId: ID2 }) }),
    );
    refuses(trainingSessionDetailSchema, detail({ feedback: feedback({ sessionId: ID2 }) }));
  });
});

describe('trainingWeekResponseSchema', () => {
  const sessionOfWeek = (n: number) => ({ ...detail(), id: uuid(n), exercises: [] });

  it('reads up to 20 sessions: a long first week a former program held more than 14 in (#469)', () => {
    expect(MAX_SESSIONS_READ_PER_WEEK).toBe(MAX_SESSIONS_PER_DAY * MAX_PROGRAM_WEEK_DAYS);
    const sessions = Array.from({ length: MAX_SESSIONS_READ_PER_WEEK }, (_, i) =>
      sessionOfWeek(i + 10),
    );
    accepts(trainingWeekResponseSchema, { program: program({ id: ID2 }), weekNumber: 3, sessions });
    refuses(trainingWeekResponseSchema, {
      program: program({ id: ID2 }),
      weekNumber: 3,
      sessions: [...sessions, sessionOfWeek(99)],
    });
    accepts(trainingActiveProgramResponseSchema, {
      program: program({ id: ID2 }),
      currentWeek: 3,
      sessions,
      ...SERVER_NOW,
    });
    const history = trainingHistoryResponseSchema.parse({
      weeks: [{ weekNumber: 1, plannedSessions: MAX_SESSIONS_READ_PER_WEEK, sessions: [] }],
    });
    expect(history.weeks[0]?.plannedSessions).toBe(MAX_SESSIONS_READ_PER_WEEK);
  });

  it('reads no program, its week empty', () => {
    accepts(trainingWeekResponseSchema, { program: null, weekNumber: 1, sessions: [] });
    refuses(trainingWeekResponseSchema, {
      program: null,
      weekNumber: 3,
      sessions: [sessionOfWeek(1)],
    });
  });

  it('refuses a session of another week, and a week past the program', () => {
    refuses(trainingWeekResponseSchema, {
      program: program(),
      weekNumber: 4,
      sessions: [sessionOfWeek(1)],
    });
    refuses(trainingWeekResponseSchema, { program: program(), weekNumber: 13, sessions: [] });
  });

  it('refuses a session of another program', () => {
    accepts(trainingWeekResponseSchema, {
      program: program({ id: ID2 }),
      weekNumber: 3,
      sessions: [sessionOfWeek(1)],
    });
    refuses(trainingWeekResponseSchema, {
      program: program({ id: ID3 }),
      weekNumber: 3,
      sessions: [sessionOfWeek(1)],
    });
  });
});

/** The day and the hour of the server, as `GET /training/program` gives them. */
const SERVER_NOW = { today: '2026-12-23', time: '18:30' };

describe('trainingActiveProgramResponseSchema', () => {
  it('carries the day and the hour of the server, the week chosen in its time zone', () => {
    const empty = { program: null, currentWeek: null, sessions: [] };
    accepts(trainingActiveProgramResponseSchema, { ...empty, ...SERVER_NOW });
    refuses(trainingActiveProgramResponseSchema, empty);
    refuses(trainingActiveProgramResponseSchema, { ...empty, ...SERVER_NOW, today: '2026-02-30' });
    refuses(trainingActiveProgramResponseSchema, { ...empty, ...SERVER_NOW, time: '24:00' });
    refuses(trainingActiveProgramResponseSchema, { ...empty, today: '2026-12-23' });
  });

  it('reads the active program and its current week', () => {
    accepts(trainingActiveProgramResponseSchema, {
      program: program({ id: ID2 }),
      currentWeek: 3,
      sessions: [{ ...detail(), exercises: [] }],
      ...SERVER_NOW,
    });
  });

  it('refuses a session of another program', () => {
    refuses(trainingActiveProgramResponseSchema, {
      program: program({ id: ID3 }),
      currentWeek: 3,
      sessions: [{ ...detail(), exercises: [] }],
      ...SERVER_NOW,
    });
  });

  it('reads no program: no week, no session — the page shows its empty state', () => {
    accepts(trainingActiveProgramResponseSchema, {
      program: null,
      currentWeek: null,
      sessions: [],
      ...SERVER_NOW,
    });
    refuses(trainingActiveProgramResponseSchema, {
      program: null,
      currentWeek: 1,
      sessions: [],
      ...SERVER_NOW,
    });
    refuses(trainingActiveProgramResponseSchema, {
      program: program(),
      currentWeek: null,
      sessions: [],
      ...SERVER_NOW,
    });
  });

  it('refuses a current week past the program, or a session of another week', () => {
    refuses(trainingActiveProgramResponseSchema, {
      program: program(),
      currentWeek: 13,
      sessions: [],
      ...SERVER_NOW,
    });
    refuses(trainingActiveProgramResponseSchema, {
      program: program(),
      currentWeek: 2,
      sessions: [{ ...detail(), exercises: [] }],
      ...SERVER_NOW,
    });
  });
});

describe('trainingHistoryResponseSchema', () => {
  /** A session done, in detail, of the week 3. */
  const done = (overrides: Record<string, unknown> = {}) =>
    detail({ status: 'done', exercises: [], ...overrides });

  it('reads the sessions done by week in detail, and how many the week planned', () => {
    const parsed = trainingHistoryResponseSchema.parse({
      weeks: [
        {
          weekNumber: 3,
          plannedSessions: 5,
          sessions: [
            done({ feedback: feedback(), painsDuring: [{ painId: ID4, value: 2 }] }),
            done({ id: ID3 }),
            done({ type: 'swim' }),
          ],
        },
      ],
    });
    expect(parsed.weeks[0]?.plannedSessions).toBe(5);
    expect(parsed.weeks[0]?.sessions).toHaveLength(2);
    expect(parsed.weeks[0]?.sessions[0]?.painsDuring).toEqual([{ painId: ID4, value: 2 }]);
  });

  it('leaves out a session that is not done', () => {
    expect(
      trainingHistoryResponseSchema.parse({
        weeks: [
          {
            weekNumber: 3,
            plannedSessions: 2,
            sessions: [done({ status: 'planned' }), done({ status: 'skipped', id: ID3 })],
          },
        ],
      }).weeks[0]?.sessions,
    ).toEqual([]);
  });

  it('leaves out a feeling of another session, and a session of another week', () => {
    expect(
      trainingHistoryResponseSchema.parse({
        weeks: [
          {
            weekNumber: 3,
            plannedSessions: 1,
            sessions: [done({ feedback: feedback({ sessionId: ID2 }) })],
          },
        ],
      }).weeks[0]?.sessions,
    ).toEqual([]);
    expect(
      trainingHistoryResponseSchema.parse({
        weeks: [{ weekNumber: 2, plannedSessions: 1, sessions: [done()] }],
      }).weeks[0]?.sessions,
    ).toEqual([]);
  });

  it('refuses a count of sessions planned out of bounds', () => {
    refuses(trainingHistoryResponseSchema, {
      weeks: [{ weekNumber: 3, plannedSessions: -1, sessions: [] }],
    });
    refuses(trainingHistoryResponseSchema, {
      weeks: [{ weekNumber: 3, plannedSessions: MAX_SESSIONS_READ_PER_WEEK + 1, sessions: [] }],
    });
  });
});

describe('trainingExerciseProgressResponseSchema', () => {
  const point = (overrides: Record<string, unknown> = {}) => ({
    sessionId: ID,
    day: '2026-12-16',
    sets: 3,
    reps: 30,
    workloadKg: 480,
    maxLoadKg: 16,
    ...overrides,
  });

  it('reads the workload of an exercise session by session', () => {
    const parsed = trainingExerciseProgressResponseSchema.parse({
      exerciseId: ID2,
      name: 'Squat avec haltères',
      points: [point(), point({ maxLoadKg: null, workloadKg: 0 }), point({ sets: -1 })],
    });
    expect(parsed.points).toHaveLength(2);
  });

  it('refuses a point on a day the calendar does not hold, or of a negative workload', () => {
    const points = (value: Record<string, unknown>) =>
      trainingExerciseProgressResponseSchema.parse({
        exerciseId: ID2,
        name: 'Squat',
        points: [value],
      }).points;
    expect(points(point({ day: '2026-02-30' }))).toEqual([]);
    expect(points(point({ workloadKg: -1 }))).toEqual([]);
  });
});

describe('trainingProgressResponseSchema', () => {
  const set = (overrides: Record<string, unknown> = {}) => ({
    reps: 10,
    loadKg: 40,
    durationSeconds: null,
    ...overrides,
  });
  const point = (overrides: Record<string, unknown> = {}) => ({
    sessionId: ID,
    day: '2026-12-16',
    value: 40,
    sets: [set(), set()],
    ...overrides,
  });
  const exercise = (overrides: Record<string, unknown> = {}) => ({
    key: `exercise:${ID2}`,
    exerciseId: ID2,
    name: 'Presse à cuisses',
    kind: 'load',
    points: [point()],
    ...overrides,
  });
  const run = (overrides: Record<string, unknown> = {}) => ({
    sessionId: ID3,
    day: '2026-12-22',
    type: 'run',
    title: 'Footing',
    distanceMeters: 6_100,
    durationSeconds: 2_340,
    elevationGainMeters: null,
    ...overrides,
  });
  const read = (value: Record<string, unknown>) => trainingProgressResponseSchema.parse(value);

  it('reads the curves of the exercises and the runs', () => {
    const parsed = read({
      exercises: [
        exercise(),
        exercise({ key: 'name:gainage', exerciseId: null, name: 'Gainage', kind: 'duration' }),
      ],
      runs: [run(), run({ distanceMeters: null, type: 'trail', elevationGainMeters: 120 })],
    });
    expect(parsed.exercises.map((entry) => entry.kind)).toEqual(['load', 'duration']);
    expect(parsed.runs).toHaveLength(2);
  });

  it('leaves out a damaged exercise, point or run, and keeps the others', () => {
    const parsed = read({
      exercises: [
        exercise({ kind: 'weight' }),
        exercise({ points: [point(), point({ day: '2026-02-30' }), point({ value: -1 })] }),
        exercise({ points: [point({ sets: [] })] }),
        exercise({ points: [point({ sets: [set({ reps: null, durationSeconds: null })] })] }),
      ],
      runs: [run(), run({ type: 'gym' }), run({ durationSeconds: 0 })],
    });
    // The second exercise keeps its point alone; the others are left out, the last two without
    // any point left.
    expect(parsed.exercises.map((entry) => entry.points.length)).toEqual([1]);
    expect(parsed.runs).toHaveLength(1);
  });

  it('holds the sets of an exercise named twice in a session, as many as the session holds', () => {
    const many = Array.from({ length: MAX_EXERCISES_PER_SESSION * MAX_SETS_PER_EXERCISE }, () =>
      set(),
    );
    expect(
      read({ exercises: [exercise({ points: [point({ sets: many })] })], runs: [] }).exercises,
    ).toHaveLength(1);
    expect(
      read({ exercises: [exercise({ points: [point({ sets: [...many, set()] })] })], runs: [] })
        .exercises,
    ).toEqual([]);
  });

  it('refuses a response without its lists', () => {
    refuses(trainingProgressResponseSchema, { exercises: [] });
    refuses(trainingProgressResponseSchema, { runs: [] });
  });
});

describe('trainingSetLogSchema', () => {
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

  it('refuses a set without repetitions nor duration, or a load too fine', () => {
    refuses(trainingSetLogRequestSchema, { sessionExerciseId: ID, setNumber: 2 });
    refuses(trainingSetLogRequestSchema, {
      sessionExerciseId: ID,
      setNumber: 2,
      reps: 8,
      loadKg: 16.01,
    });
  });
});

describe('trainingRunLogSchema', () => {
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

  it('reads an empty note as none', () => {
    expect(trainingRunLogRequestSchema.parse({ durationSeconds: 2780, note: ' ' }).note).toBe(null);
  });
});

describe('trainingFeedbackSchema', () => {
  it('bounds the difficulty from 1 to 10', () => {
    accepts(trainingFeedbackSchema, feedback({ difficulty: 1 }));
    accepts(trainingFeedbackSchema, feedback({ difficulty: 10 }));
    refuses(trainingFeedbackSchema, feedback({ difficulty: 0 }));
    refuses(trainingFeedbackSchema, feedback({ difficulty: 11 }));
  });

  it('knows three forms', () => {
    for (const form of ['tired', 'normal', 'fresh']) {
      accepts(trainingFeedbackSchema, feedback({ form }));
    }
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

  it('reads an empty note as none', () => {
    expect(
      trainingFeedbackRequestSchema.parse({ difficulty: 5, form: 'tired', note: '\u200B ' }).note,
    ).toBe(null);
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
      painId: uuid(i),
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

  it('reads an empty field of the form as none', () => {
    expect(
      trainingPainCreateRequestSchema.parse({
        zone: 'Bas du dos',
        description: '',
        since: ' ',
        trigger: 'Assis longtemps',
      }),
    ).toEqual({ zone: 'Bas du dos', description: null, since: null, trigger: 'Assis longtemps' });
  });

  it('refuses a pain without zone, or one too long', () => {
    refuses(trainingPainCreateRequestSchema, {});
    refuses(trainingPainCreateRequestSchema, { zone: '' });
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

  it('reads an emptied field as removed', () => {
    expect(trainingPainUpdateRequestSchema.parse({ since: '' })).toEqual({ since: null });
  });

  it('refuses an empty change and an unknown status', () => {
    refuses(trainingPainUpdateRequestSchema, {});
    refuses(trainingPainUpdateRequestSchema, { status: 'gone' });
  });
});

describe('trainingSessionRescheduleRequestSchema', () => {
  it('moves a session to a day: without an hour it keeps its own, `null` takes it away', () => {
    expect(
      trainingSessionRescheduleRequestSchema.parse({ action: 'move', day: '2026-12-17' }),
    ).toEqual({ action: 'move', day: '2026-12-17' });
    expect(
      trainingSessionRescheduleRequestSchema.parse({
        action: 'move',
        day: '2026-12-17',
        time: null,
      }),
    ).toEqual({ action: 'move', day: '2026-12-17', time: null });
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

describe('trainingExerciseSchema', () => {
  it('accepts an entry of Everkinetic, and one Murphy added without images', () => {
    expect(trainingExerciseSchema.parse(exercise())).toEqual(exercise());
    accepts(
      trainingExerciseSchema,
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
    refuses(trainingExerciseSchema, exercise({ license: null }));
  });

  it('accepts a stretch of free-exercise-db with its photos, and wants its license', () => {
    const stretch = exercise({
      source: 'free-exercise-db',
      slug: 'fedb-cat-stretch',
      images: {
        start: 'exercises/fedb-cat-stretch-start.jpg',
        end: 'exercises/fedb-cat-stretch-end.jpg',
      },
      license: 'Unlicense',
    });
    expect(trainingExerciseSchema.parse(stretch)).toEqual(stretch);
    refuses(trainingExerciseSchema, { ...stretch, license: null });
  });

  it('refuses images on an entry Murphy added', () => {
    refuses(trainingExerciseSchema, exercise({ source: 'murphy', license: null }));
  });

  it('refuses a slug that is not lowercase words joined by dashes', () => {
    for (const slug of ['Dumbbell-Squat', 'dumbbell squat', '-squat', 'squat-', '../x', '']) {
      refuses(trainingExerciseSchema, exercise({ slug }));
    }
  });

  it('refuses an image path that climbs or is neither an SVG nor a JPEG', () => {
    for (const start of [
      '../secret.svg',
      '/etc/x.svg',
      'exercises/x.png',
      'exercises/x.jpeg',
      'exercises/x.svg.jpg.txt',
      'a//b.svg',
      '',
    ]) {
      refuses(trainingExerciseSchema, exercise({ images: { start, end: 'exercises/x.svg' } }));
    }
  });

  it('holds a step up to the cap, refuses one beyond', () => {
    accepts(
      trainingExerciseSchema,
      exercise({ steps: ['a'.repeat(MAX_TRAINING_EXERCISE_STEP_LENGTH)] }),
    );
    refuses(
      trainingExerciseSchema,
      exercise({ steps: ['a'.repeat(MAX_TRAINING_EXERCISE_STEP_LENGTH + 1)] }),
    );
  });

  it('caps the steps, the mistakes and the muscles', () => {
    refuses(trainingExerciseSchema, exercise({ steps: Array.from({ length: 21 }, () => 'Pas') }));
    refuses(
      trainingExerciseSchema,
      exercise({ mistakes: Array.from({ length: 11 }, () => 'Faute') }),
    );
    refuses(
      trainingExerciseSchema,
      exercise({ primaryMuscles: Array.from({ length: 11 }, () => 'm') }),
    );
  });

  it('refuses an unknown source', () => {
    refuses(trainingExerciseSchema, exercise({ source: 'web' }));
  });
});

describe('trainingExerciseSearchQuerySchema', () => {
  it('searches by name, muscle or equipment, 20 results by default', () => {
    expect(trainingExerciseSearchQuerySchema.parse({ q: ' squat ' })).toEqual({
      q: 'squat',
      limit: 20,
    });
    accepts(trainingExerciseSearchQuerySchema, { muscle: 'quadriceps' });
    accepts(trainingExerciseSearchQuerySchema, { equipment: 'haltères', limit: '50' });
  });

  it('reads an empty criterion as absent, and refuses a search without any', () => {
    refuses(trainingExerciseSearchQuerySchema, {});
    refuses(trainingExerciseSearchQuerySchema, { q: '' });
    expect(trainingExerciseSearchQuerySchema.parse({ q: '', muscle: 'dos' })).toEqual({
      muscle: 'dos',
      limit: 20,
    });
  });

  it('reads an empty limit as the default', () => {
    expect(trainingExerciseSearchQuerySchema.parse({ q: 'squat', limit: '' })).toEqual({
      q: 'squat',
      limit: 20,
    });
    expect(trainingExerciseSearchQuerySchema.parse({ q: 'squat', limit: ' ' }).limit).toBe(20);
  });

  it('bounds the number of results, and the length of a criterion', () => {
    refuses(trainingExerciseSearchQuerySchema, { q: 'squat', limit: '0' });
    refuses(trainingExerciseSearchQuerySchema, { q: 'squat', limit: '51' });
    refuses(trainingExerciseSearchQuerySchema, { q: 'squat', limit: 'beaucoup' });
    refuses(trainingExerciseSearchQuerySchema, { q: 'a'.repeat(61) });
  });
});

describe('trainingExerciseSearchResponseSchema', () => {
  it('reads the entries found one by one', () => {
    const found = {
      id: ID,
      slug: 'dumbbell-squat',
      name: 'Squat avec haltères',
      translated: true,
      primaryMuscles: ['quadriceps'],
      equipment: ['haltères'],
      level: null,
      hasImages: true,
      source: 'everkinetic',
    };
    const parsed = trainingExerciseSearchResponseSchema.parse({
      exercises: [found, { ...found, slug: 'Bad Slug' }],
    });
    expect(parsed.exercises).toEqual([found]);
  });
});
