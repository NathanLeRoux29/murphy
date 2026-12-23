import { describe, expect, it } from 'vitest';
import { MAX_SESSIONS_PER_WEEK, MAX_SESSIONS_READ_PER_WEEK, MAX_TRAINING_PAINS } from './training';
import {
  MAX_TRAINING_CARD_CHANGES,
  MAX_TRAINING_CHANGE_LENGTH,
  trainingCardSchema,
} from './trainingCards';

const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';

function accepts(value: unknown): void {
  expect(trainingCardSchema.safeParse(value).success).toBe(true);
}

function refuses(value: unknown): void {
  expect(trainingCardSchema.safeParse(value).success).toBe(false);
}

/** The session a card points at. */
const session = {
  id: ID,
  weekNumber: 3,
  type: 'run',
  title: 'Fractionné court',
  day: '2026-12-18',
  time: '18:30',
};

/** An exercise planned in a session of a card. */
const exercise = {
  exerciseId: ID2,
  name: 'Squat avec haltères',
  sets: 3,
  reps: 10,
  durationSeconds: null,
  loadKg: 16,
  restSeconds: 90,
  painTip: null,
};

/** A run block planned in a session of a card. */
const block = {
  label: 'Échauffement',
  durationSeconds: 900,
  distanceMeters: null,
  repetitions: null,
  paceMinSecondsPerKm: 410,
  paceMaxSecondsPerKm: 435,
  expectedFeeling: 'Tu peux parler',
};

/** A session planned by a card: it has no id yet. */
function planned(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'gym',
    title: 'Salle · bas du corps',
    day: '2026-12-16',
    time: '18:30',
    plannedMinutes: 60,
    why: 'Le renfo du genou.',
    exercises: [exercise],
    runBlocks: [],
    ...overrides,
  };
}

const changes = [
  { tone: 'up', text: 'Sortie longue : 1 h 10 → 1 h 20' },
  { tone: 'down', text: 'Fractionné de vendredi : reporté' },
  { tone: 'same', text: 'Salle mercredi et trail samedi : gardés' },
];

/** The profile a program card writes, as Murphy gathered it. */
const profile = {
  goal: 'Remise en forme, puis un trail de 25 km',
  goalDay: null,
  level: 'beginner',
  equipment: ['salle'],
  availability: {
    sessionsPerWeek: 4,
    maxWeekdayMinutes: 60,
    maxWeekendMinutes: 120,
    excludedWeekdays: [],
  },
  reviewWeekday: 0,
  reviewTime: '19:00',
};

describe('trainingCardSchema · program', () => {
  const program = (overrides: Record<string, unknown> = {}) => ({
    kind: 'program',
    title: 'Remise en forme → trail 25 km',
    goal: 'Courir un trail de 25 km',
    startDay: '2026-12-14',
    weeks: 12,
    phases: [
      { name: 'Reprise', startWeek: 1, endWeek: 3, focus: 'Courir sans douleur.' },
      {
        name: 'Développement',
        startWeek: 4,
        endWeek: 10,
        focus: 'Monter le volume de course d’environ 10 % par semaine.',
      },
      { name: 'Affûtage', startWeek: 11, endWeek: 12, focus: 'Baisser le volume avant le trail.' },
    ],
    profile,
    sessions: [
      planned(),
      planned({
        type: 'run',
        title: 'Footing',
        day: '2026-12-17',
        exercises: [],
        runBlocks: [block],
      }),
    ],
    painZones: ['Genou droit', 'Bas du dos'],
    ...overrides,
  });

  it('shows the program to create, with the profile it writes and its first week', () => {
    expect(trainingCardSchema.parse(program())).toEqual(program());
  });

  it('reads a card before #470, its phases without what they work on, with focus null', () => {
    const parsed = trainingCardSchema.parse(
      program({ phases: [{ name: 'Reprise', startWeek: 1, endWeek: 12 }] }),
    );
    expect(parsed.kind === 'program' && parsed.phases).toEqual([
      { name: 'Reprise', startWeek: 1, endWeek: 12, focus: null },
    ]);
  });

  it('says the program it archives, the pains it adds and the profile it replaces, as the trial found them', () => {
    const card = program({
      archivedTitle: 'Remise en forme',
      addedPainZones: ['Genou droit'],
      profileReplaced: true,
    });
    expect(trainingCardSchema.parse(card)).toEqual(card);
    // A card of a server before them reads without them; the server always writes
    // `addedPainZones` (empty when no pain is added), so the app knows such a card by its
    // absence and draws the generic card with the detail instead.
    accepts(program());
    refuses(program({ archivedTitle: '' }));
    refuses(program({ profileReplaced: 'oui' }));
    refuses(
      program({
        addedPainZones: Array.from({ length: MAX_TRAINING_PAINS + 1 }, (_, i) => `Z${String(i)}`),
      }),
    );
  });

  it('fills the profile it writes as the route does', () => {
    const parsed = trainingCardSchema.parse(
      program({ profile: { ...profile, reviewWeekday: undefined, reviewTime: undefined } }),
    );
    expect(parsed.kind === 'program' && parsed.profile.reviewTime).toBe('19:00');
  });

  it('refuses a program without profile, or with a profile the route would refuse', () => {
    refuses(program({ profile: undefined }));
    refuses(program({ profile: { ...profile, goal: '' } }));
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

  it('wants sessions in its first week, one at least', () => {
    refuses(program({ sessions: [] }));
    accepts(
      program({ sessions: [planned({ day: '2026-12-14' }), planned({ day: '2026-12-20' })] }),
    );
    refuses(program({ sessions: [planned({ day: '2026-12-13' })] }));
    refuses(program({ sessions: [planned({ day: '2026-12-21' })] }));
  });

  it('reads its first week from Monday to Sunday: to the Sunday, or the Sunday after from a Friday', () => {
    // From a Thursday: the first week ends on the Sunday 20th.
    accepts(program({ startDay: '2026-12-17', sessions: [planned({ day: '2026-12-20' })] }));
    refuses(program({ startDay: '2026-12-17', sessions: [planned({ day: '2026-12-21' })] }));
    // From a Saturday: it runs to the Sunday after, the 27th — nine days.
    accepts(program({ startDay: '2026-12-19', sessions: [planned({ day: '2026-12-27' })] }));
    refuses(program({ startDay: '2026-12-19', sessions: [planned({ day: '2026-12-28' })] }));
    refuses(program({ startDay: '2026-12-19', sessions: [planned({ day: '2026-12-18' })] }));
  });

  it('holds two sessions a day at most', () => {
    accepts(program({ sessions: [planned(), planned()] }));
    refuses(program({ sessions: [planned(), planned(), planned()] }));
  });

  it('refuses run blocks on a session that is not a run, and a planned exercise unclear', () => {
    refuses(program({ sessions: [planned({ runBlocks: [block] })] }));
    refuses(
      program({ sessions: [planned({ exercises: [{ ...exercise, durationSeconds: 30 }] })] }),
    );
  });

  it('caps the sessions, their exercises and the pains', () => {
    const sessions = Array.from({ length: MAX_SESSIONS_PER_WEEK }, (_, i) =>
      planned({ day: `2026-12-${String(14 + Math.floor(i / 2))}` }),
    );
    accepts(program({ sessions }));
    refuses(program({ sessions: [...sessions, planned()] }));
    refuses(
      program({ sessions: [planned({ exercises: Array.from({ length: 21 }, () => exercise) })] }),
    );
    const zones = Array.from({ length: MAX_TRAINING_PAINS + 1 }, (_, i) => `Zone ${String(i)}`);
    refuses(program({ painZones: zones }));
    accepts(program({ painZones: zones.slice(1) }));
  });

  it('refuses the same exercise of the catalog twice in a session, as the server does', () => {
    refuses(program({ sessions: [planned({ exercises: [exercise, { ...exercise, sets: 2 }] })] }));
    // Free exercises have no entry of the catalog: they never meet.
    const free = { ...exercise, exerciseId: null };
    accepts(program({ sessions: [planned({ exercises: [free, free] })] }));
    // Once in each of two sessions is fine.
    accepts(program({ sessions: [planned(), planned({ day: '2026-12-15' })] }));
  });
});

describe('trainingCardSchema · week', () => {
  const week = (overrides: Record<string, unknown> = {}) => ({
    kind: 'week',
    weekNumber: 4,
    startDay: '2026-12-21',
    endDay: '2026-12-27',
    sessions: [planned({ day: '2026-12-23' })],
    changes,
    postponed: [],
    removed: [],
    revised: [],
    ...overrides,
  });

  /** A session planned of the week, which the card postpones or removes. */
  const planned4 = (overrides: Record<string, unknown> = {}) => ({
    ...session,
    weekNumber: 4,
    day: '2026-12-24',
    ...overrides,
  });

  it('shows the week proposed, its sessions and its changes', () => {
    expect(trainingCardSchema.parse(week())).toEqual(week());
  });

  it('shows the sessions it postpones to the week after and those it removes', () => {
    const card = week({ postponed: [planned4()], removed: [planned4({ id: ID2 })] });
    expect(trainingCardSchema.parse(card)).toEqual(card);
    refuses(week({ postponed: undefined }));
    refuses(week({ removed: [planned4({ weekNumber: 3 })] }));
    refuses(week({ postponed: [planned4({ day: '2026-12-20' })] }));
    refuses(week({ postponed: [planned4(), planned4()] }));
  });

  it('removes up to 20 sessions: a long first week a former program held more than 14 in', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        planned4({ id: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}` }),
      );
    accepts(week({ removed: many(MAX_SESSIONS_READ_PER_WEEK) }));
    refuses(week({ removed: many(MAX_SESSIONS_READ_PER_WEEK + 1) }));
  });

  it('shows what changes in the sessions it keeps, as the server writes it', () => {
    const revised = ['Squat : 3 × 10 à 16 kg → 8 × 10 à 40 kg'];
    expect(trainingCardSchema.parse(week({ changes: [], revised }))).toEqual(
      week({ changes: [], revised }),
    );
    refuses(week({ revised: undefined }));
    refuses(week({ revised: [' \u200B '] }));
    refuses(week({ revised: ['a'.repeat(MAX_TRAINING_CHANGE_LENGTH + 1)] }));
    refuses(
      week({ revised: Array.from({ length: MAX_TRAINING_CARD_CHANGES + 1 }, () => 'Squat') }),
    );
  });

  it('caps the changes, none needed when it postpones or removes a session', () => {
    refuses(week({ changes: [] }));
    accepts(week({ changes: [], removed: [planned4()] }));
    accepts(week({ changes: [], postponed: [planned4()] }));
    const many = Array.from({ length: MAX_TRAINING_CARD_CHANGES }, () => changes[0]);
    accepts(week({ changes: many }));
    refuses(week({ changes: [...many, changes[0]] }));
  });

  it('refuses an unknown tone, and a change too long or empty once cleaned', () => {
    refuses(week({ changes: [{ tone: 'green', text: 'Gainage ajouté' }] }));
    refuses(week({ changes: [{ tone: 'up', text: 'a'.repeat(MAX_TRAINING_CHANGE_LENGTH + 1) }] }));
    refuses(week({ changes: [{ tone: 'up', text: ' \u200B ' }] }));
  });

  it('cleans the text of a change', () => {
    const parsed = trainingCardSchema.parse(
      week({ changes: [{ tone: 'up', text: 'Gainage\u200B\najouté' }] }),
    );
    expect(parsed.kind === 'week' && parsed.changes[0]?.text).toBe('Gainage ajouté');
  });

  it('spans ten days at most — a long first week —, never backwards', () => {
    refuses(week({ endDay: '2026-12-20' }));
    accepts(week({ endDay: '2026-12-23' }));
    accepts(week({ endDay: '2026-12-28' }));
    accepts(week({ endDay: '2026-12-30', sessions: [planned({ day: '2026-12-30' })] }));
    refuses(week({ endDay: '2026-12-31' }));
  });

  it('holds its sessions within its days, 14 at most, none at all allowed', () => {
    refuses(week({ sessions: [planned({ day: '2026-12-28' })] }));
    refuses(week({ sessions: [planned({ day: '2026-12-20' })] }));
    accepts(week({ sessions: [] }));
    const sessions = Array.from({ length: MAX_SESSIONS_PER_WEEK }, (_, i) =>
      planned({ day: `2026-12-${String(21 + Math.floor(i / 2))}` }),
    );
    accepts(week({ sessions }));
    refuses(week({ sessions: [...sessions, planned({ day: '2026-12-22' })] }));
  });

  it('holds two sessions a day at most', () => {
    const day = planned({ day: '2026-12-22' });
    accepts(week({ sessions: [day, day] }));
    refuses(week({ sessions: [day, day, day] }));
  });

  it('refuses the same exercise of the catalog twice in a session, as the server does', () => {
    refuses(week({ sessions: [planned({ day: '2026-12-23', exercises: [exercise, exercise] })] }));
    accepts(
      week({
        sessions: [planned({ day: '2026-12-23' }), planned({ day: '2026-12-24' })],
      }),
    );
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
      session,
      to: { day: '2026-12-18', time: '07:00' },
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

  it('refuses a move to where the session already stands', () => {
    refuses({
      kind: 'session_move',
      session,
      to: { day: '2026-12-18', time: '18:30' },
      calendarFollows: false,
    });
  });

  it('shows a session postponed to the same day of the week after', () => {
    accepts({
      kind: 'session_postpone',
      session,
      to: { weekNumber: 4, day: '2026-12-25' },
      calendarFollows: true,
    });
    accepts({
      kind: 'session_postpone',
      session: { ...session, day: '2026-12-28' },
      to: { weekNumber: 4, day: '2027-01-04' },
      calendarFollows: false,
    });
  });

  it('shows a session postponed from a long first week: the same day of the week, 14 days later', () => {
    accepts({
      kind: 'session_postpone',
      session: { ...session, weekNumber: 1, day: '2026-12-19' },
      to: { weekNumber: 2, day: '2027-01-02' },
      calendarFollows: false,
    });
    refuses({
      kind: 'session_postpone',
      session: { ...session, weekNumber: 1, day: '2026-12-19' },
      to: { weekNumber: 2, day: '2027-01-09' },
      calendarFollows: false,
    });
    // Only a first week runs past seven days: from week 2 on, 7 days later only.
    refuses({
      kind: 'session_postpone',
      session: { ...session, weekNumber: 2, day: '2026-12-19' },
      to: { weekNumber: 3, day: '2027-01-02' },
      calendarFollows: false,
    });
  });

  it('refuses a postponement to another week or another day', () => {
    refuses({
      kind: 'session_postpone',
      session,
      to: { weekNumber: 5, day: '2026-12-25' },
      calendarFollows: true,
    });
    refuses({
      kind: 'session_postpone',
      session,
      to: { weekNumber: 4, day: '2026-12-24' },
      calendarFollows: true,
    });
    refuses({
      kind: 'session_postpone',
      session: { ...session, weekNumber: 52 },
      to: { weekNumber: 53, day: '2026-12-25' },
      calendarFollows: true,
    });
  });

  it('shows a session skipped', () => {
    accepts({ kind: 'session_skip', session, calendarFollows: false });
  });

  it('refuses a session of an unknown type, on a day the calendar does not hold, without week', () => {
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
    refuses({
      kind: 'session_skip',
      session: { ...session, weekNumber: undefined },
      calendarFollows: false,
    });
  });
});

describe('trainingCardSchema · session_log', () => {
  const run = {
    distanceMeters: 7400,
    durationSeconds: 2780,
    elevationGainMeters: 40,
    intervalsDone: 10,
    note: null,
  };
  const log = (overrides: Record<string, unknown> = {}) => ({
    kind: 'session_log',
    session,
    exercises: [],
    run,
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

  it('refuses a run on a session that is not a run', () => {
    refuses(log({ session: { ...session, type: 'gym' } }));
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
    refuses(log({ run: { ...run, durationSeconds: null } }));
    refuses(log({ pains: [{ zone: 'Genou droit', value: 11 }] }));
    refuses(log({ feedback: { difficulty: 0, form: 'normal' } }));
  });

  it('refuses the same zone twice, whatever its case or accents', () => {
    refuses(
      log({
        pains: [
          { zone: 'Genou droit', value: 2 },
          { zone: 'genou  DROIT', value: 3 },
        ],
      }),
    );
    refuses(
      log({
        pains: [
          { zone: 'Épaule', value: 2 },
          { zone: 'epaule', value: 3 },
        ],
      }),
    );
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
    refuses({
      kind: 'pain',
      operation: 'update',
      pain: { id: null, ...fields },
      before: { trigger: 'La descente' },
    });
  });

  it('wants what came before on a change, one field at least', () => {
    refuses({ kind: 'pain', operation: 'update', pain: { id: ID, ...fields } });
    refuses({ kind: 'pain', operation: 'update', pain: { id: ID, ...fields }, before: {} });
  });

  it('shows a pain closed, without anything before', () => {
    accepts({ kind: 'pain', operation: 'resolve', pain: { id: ID, ...fields } });
    refuses({ kind: 'pain', operation: 'resolve', pain: { id: null, ...fields } });
    refuses({
      kind: 'pain',
      operation: 'resolve',
      pain: { id: ID, ...fields },
      before: { zone: 'Genou' },
    });
  });

  it('reads an empty facultative text as none', () => {
    const parsed = trainingCardSchema.parse({
      kind: 'pain',
      operation: 'create',
      pain: { id: null, ...fields, since: '' },
    });
    expect(parsed.kind === 'pain' && parsed.pain.since).toBeNull();
  });

  it('refuses a zone too long and an unknown operation', () => {
    refuses({
      kind: 'pain',
      operation: 'create',
      pain: { ...fields, id: null, zone: 'a'.repeat(61) },
    });
    refuses({ kind: 'pain', operation: 'delete', pain: { id: ID, ...fields } });
  });

  it('shows a reading of a pain asked any time, from 0 to 10', () => {
    accepts({ kind: 'pain', operation: 'check', pain: { id: ID, ...fields }, check: 4 });
    refuses({ kind: 'pain', operation: 'check', pain: { id: ID, ...fields } });
    refuses({ kind: 'pain', operation: 'check', pain: { id: null, ...fields }, check: 4 });
    refuses({ kind: 'pain', operation: 'check', pain: { id: ID, ...fields }, check: 11 });
    refuses({ kind: 'pain', operation: 'check', pain: { id: ID, ...fields }, check: 2.5 });
  });

  it('notes a reading with a pain added or changed, never with one closed', () => {
    accepts({ kind: 'pain', operation: 'create', pain: { id: null, ...fields }, check: 3 });
    accepts({
      kind: 'pain',
      operation: 'update',
      pain: { id: ID, ...fields },
      before: { trigger: 'La descente' },
      check: 0,
    });
    refuses({ kind: 'pain', operation: 'resolve', pain: { id: ID, ...fields }, check: 1 });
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

describe('trainingCardSchema · phases', () => {
  /** « Compléter le programme »: the program's title, each phase with what it works on (#471). */
  const card = (phases: unknown[]) => ({
    kind: 'phases',
    title: 'Reprise course et renfo',
    phases,
  });
  const reprise = {
    name: 'Reprise',
    startWeek: 1,
    endWeek: 4,
    focus: 'On réhabitue le corps : course facile et renfo léger.',
  };
  const affutage = {
    name: 'Affûtage',
    startWeek: 11,
    endWeek: 12,
    focus: 'On baisse le volume pour arriver frais.',
  };

  it('shows every phase with what it works on, cleaned', () => {
    accepts(card([reprise, affutage]));
    expect(
      trainingCardSchema.parse(card([{ ...reprise, focus: `  ${reprise.focus}\n` }])),
    ).toMatchObject({ phases: [{ focus: reprise.focus }] });
  });

  it('refuses a phase without what it works on, one too long, or none', () => {
    refuses(card([{ ...reprise, focus: null }]));
    refuses(card([{ ...reprise, focus: '' }]));
    refuses(card([{ ...reprise, focus: 'a'.repeat(161) }]));
    refuses(card([]));
  });

  it('refuses phases out of order or overlapping', () => {
    refuses(card([affutage, reprise]));
    refuses(card([reprise, { ...affutage, startWeek: 4 }]));
  });
});

describe('trainingCardSchema', () => {
  it('refuses an unknown kind', () => {
    refuses({ kind: 'nutrition' });
  });
});
