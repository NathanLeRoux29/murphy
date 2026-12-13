import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { MAX_TRAINING_PAINS } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from './schema';
import { createTrainingProgramStore } from './training';
import { TrainingError } from './trainingError';
import { createTrainingPainStore } from './trainingPains';
import { createTrainingProfileStore } from './trainingProfile';
import { createTrainingStart, type TrainingStart } from './trainingStart';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

const profile = {
  goal: 'Remise en forme',
  level: 'beginner' as const,
  availability: {
    sessionsPerWeek: 3,
    maxWeekdayMinutes: 60,
    maxWeekendMinutes: 90,
    excludedWeekdays: [],
  },
};

const program = {
  title: 'Remise en forme',
  goal: 'Courir 10 km',
  startDay: '2026-12-14',
  weeks: 4,
  phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4 }],
  sessions: [
    {
      type: 'home' as const,
      title: 'Renfo maison',
      day: '2026-12-14',
      time: null,
      plannedMinutes: 40,
      why: null,
      exercises: [],
      runBlocks: [],
    },
  ],
};

describe('createTrainingStart', () => {
  let sqlite: Database.Database;
  let erased: number;
  let stores: {
    profile: ReturnType<typeof createTrainingProfileStore>;
    pains: ReturnType<typeof createTrainingPainStore>;
    programs: ReturnType<typeof createTrainingProgramStore>;
  };
  let start: TrainingStart;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder });
    erased = 0;
    // As the base does it: inside a transaction, nothing is committed yet and it waits.
    const afterErase = () => {
      if (!sqlite.inTransaction) erased += 1;
    };
    let clock = 1_000;
    const now = () => (clock += 1_000);
    let counter = 0;
    const ids = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
    stores = {
      profile: createTrainingProfileStore(db, now, afterErase),
      pains: createTrainingPainStore(db, now, ids, afterErase),
      programs: createTrainingProgramStore(db, now, ids, afterErase),
    };
    start = createTrainingStart({
      ...stores,
      transaction: (fn) => sqlite.transaction(fn)(),
      afterErase,
    });
  });
  afterEach(() => {
    sqlite.close();
  });

  it('writes the profile, the pains not followed yet, then the program, together', () => {
    const knee = stores.pains.createPain({ zone: 'Genou droit' });
    const started = start.startProgram({
      profile,
      painZones: ['genou DROIT', 'Bas du dos'],
      program,
    });
    expect(started.program).toMatchObject({ title: 'Remise en forme', status: 'active' });
    expect(stores.profile.getProfile()).toMatchObject({ goal: 'Remise en forme' });
    // The knee was followed already, whatever the case: only the back is added.
    expect(stores.pains.listPains().map((pain) => pain.zone)).toEqual([
      'Genou droit',
      'Bas du dos',
    ]);
    expect(started.createdPains.map((pain) => pain.zone)).toEqual(['Bas du dos']);
    expect(stores.pains.getPain(knee.id)?.status).toBe('active');
    expect(stores.programs.week(started.program.id, 1)).toHaveLength(1);
  });

  it('writes nothing when one part is refused', () => {
    for (let i = 0; i < MAX_TRAINING_PAINS; i++) {
      stores.pains.createPain({ zone: `Zone ${String(i)}` });
    }
    expect(() => start.startProgram({ profile, painZones: ['Une de trop'], program })).toThrow(
      TrainingError,
    );
    expect(stores.profile.getProfile()).toBeUndefined();
    expect(stores.programs.activeProgram()).toBeUndefined();
    expect(() =>
      start.startProgram({ profile, painZones: [], program: { ...program, weeks: 0 } }),
    ).toThrow(TrainingError);
    expect(stores.profile.getProfile()).toBeUndefined();
  });

  it('takes the profile replaced out of the base once all is written', () => {
    start.startProgram({ profile, painZones: [], program });
    expect(erased).toBe(0);
    start.startProgram({ profile, painZones: [], program });
    expect(erased).toBe(1);
  });
});
