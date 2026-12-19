import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { trainingExerciseSchema, type TrainingExercise } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';
import { createExerciseStore, type ExerciseEntry } from './exercises';
import * as schema from './schema';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

let counter = 0;
function nextId(): string {
  return `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

/** An entry of Everkinetic, translated, with its two drawings. */
function entry(
  slug: string,
  overrides: Partial<TrainingExercise> = {},
  english: ExerciseEntry['english'] = {
    name: slug,
    primaryMuscles: [],
    secondaryMuscles: [],
    equipment: [],
  },
): ExerciseEntry {
  return {
    exercise: {
      id: nextId(),
      slug,
      name: slug,
      translated: true,
      primaryMuscles: [],
      secondaryMuscles: [],
      equipment: [],
      level: null,
      source: 'everkinetic',
      steps: ['Une étape.'],
      mistakes: [],
      images: { start: `exercises/${slug}-start.svg`, end: `exercises/${slug}-end.svg` },
      license: 'CC BY-SA 4.0',
      ...overrides,
    },
    english,
  };
}

const benchPress = entry(
  'bench-press',
  {
    name: 'Développé couché à la barre',
    primaryMuscles: ['pectoraux'],
    secondaryMuscles: ['triceps'],
    equipment: ['barre', 'banc'],
    steps: ['Allonge-toi sur un banc plat.', 'Descends la barre.'],
    mistakes: ['Faire rebondir la barre sur la poitrine.'],
  },
  {
    name: 'Bench Press',
    primaryMuscles: ['pectoralis major'],
    secondaryMuscles: ['triceps brachii'],
    equipment: ['barbell', 'bench'],
  },
);
const squat = entry(
  'barbell-squat',
  {
    name: 'Squat à la barre',
    primaryMuscles: ['quadriceps'],
    secondaryMuscles: ['fessiers'],
    equipment: ['barre'],
  },
  {
    name: 'Barbell Squat',
    primaryMuscles: ['quadriceps'],
    secondaryMuscles: ['glutaeus maximus'],
    equipment: ['barbell'],
  },
);
const pushUps = entry(
  'push-ups',
  {
    name: 'Pompes',
    primaryMuscles: ['pectoraux'],
    secondaryMuscles: ['triceps'],
    equipment: ['poids du corps'],
    images: null,
  },
  {
    name: 'Push Ups',
    primaryMuscles: ['pectoralis major'],
    secondaryMuscles: [],
    equipment: ['body'],
  },
);
const closeGrip = entry(
  'close-grip-barbell-bench-press',
  {
    name: 'Développé couché prise serrée',
    primaryMuscles: ['triceps'],
    secondaryMuscles: ['pectoraux'],
    equipment: ['barre'],
  },
  {
    name: 'Close Grip Bench Press',
    primaryMuscles: ['triceps brachii'],
    secondaryMuscles: [],
    equipment: ['barbell'],
  },
);
const skullCrusher = entry(
  'lying-triceps-extension',
  { name: 'Barre au front', primaryMuscles: ['triceps'], equipment: ['barre EZ'] },
  { name: 'Lying Triceps Extension', primaryMuscles: [], secondaryMuscles: [], equipment: [] },
);

describe('exercise store', () => {
  let db: Db;

  beforeEach(() => {
    db = createDb(':memory:', { migrationsFolder });
  });

  afterEach(() => {
    db.close();
  });

  it('holds no exercise at first', () => {
    expect(db.exercises.count()).toBe(0);
    expect(db.exercises.search({ q: 'squat', limit: 20 })).toEqual([]);
  });

  it('saves entries and reads one back whole', () => {
    db.exercises.save([benchPress, squat]);
    expect(db.exercises.count()).toBe(2);
    const read = db.exercises.get(benchPress.exercise.id);
    expect(read).toEqual(benchPress.exercise);
    expect(trainingExerciseSchema.parse(read)).toEqual(read);
  });

  it('reads nothing for an unknown id', () => {
    db.exercises.save([benchPress]);
    expect(db.exercises.get('00000000-0000-4000-8000-0000000000ff')).toBeUndefined();
  });

  it('replaces an entry saved again under the same id, the others kept', () => {
    db.exercises.save([benchPress, squat]);
    db.exercises.save([{ ...benchPress, exercise: { ...benchPress.exercise, name: 'Développé' } }]);
    expect(db.exercises.count()).toBe(2);
    expect(db.exercises.get(benchPress.exercise.id)?.name).toBe('Développé');
  });

  it('refuses a batch holding an invalid entry, and writes none of it', () => {
    const invalid = entry('broken', { steps: ['x'.repeat(801)] });
    expect(() => {
      db.exercises.save([squat, invalid]);
    }).toThrow();
    expect(db.exercises.count()).toBe(0);
  });

  it('saves a stretch of free-exercise-db with its two photos', () => {
    const stretch = entry('fedb-cat-stretch', {
      name: 'Étirement du chat',
      source: 'free-exercise-db',
      level: 'beginner',
      images: {
        start: 'exercises/fedb-cat-stretch-start.jpg',
        end: 'exercises/fedb-cat-stretch-end.jpg',
      },
      license: 'Unlicense',
    });
    db.exercises.save([stretch]);
    expect(db.exercises.get(stretch.exercise.id)).toEqual(stretch.exercise);
    expect(db.exercises.imagePath(stretch.exercise.id, 1)).toBe(
      'exercises/fedb-cat-stretch-end.jpg',
    );
  });

  it('finds every stretch of free-exercise-db by « étirement » or « stretch », whatever its name', () => {
    const frogHops = entry(
      'fedb-frog-hops',
      {
        name: 'Sauts de grenouille',
        source: 'free-exercise-db',
        images: {
          start: 'exercises/fedb-frog-hops-start.jpg',
          end: 'exercises/fedb-frog-hops-end.jpg',
        },
        license: 'Unlicense',
      },
      { name: 'Frog Hops', primaryMuscles: [], secondaryMuscles: [], equipment: [] },
    );
    db.exercises.save([frogHops, squat]);
    for (const q of ['étirement', 'Etirements', 'stretch']) {
      expect(
        db.exercises.search({ q, limit: 20 }).map((found) => found.slug),
        q,
      ).toEqual(['fedb-frog-hops']);
    }
    expect(db.exercises.search({ q: 'grenouille', limit: 20 })).toHaveLength(1);
  });

  it('refuses an entry of Everkinetic without its license', () => {
    expect(() => {
      db.exercises.save([entry('no-license', { license: null })]);
    }).toThrow();
  });

  describe('search', () => {
    beforeEach(() => {
      db.exercises.save([benchPress, squat, pushUps, closeGrip, skullCrusher]);
    });

    it('finds by French name, without case nor accents', () => {
      const found = db.exercises.search({ q: 'DEVELOPPE couche', limit: 20 });
      expect(found.map((summary) => summary.slug)).toEqual([
        'bench-press',
        'close-grip-barbell-bench-press',
      ]);
    });

    it('finds by English name, and by words in any order', () => {
      expect(db.exercises.search({ q: 'press bench', limit: 20 }).map((s) => s.slug)).toEqual([
        'bench-press',
        'close-grip-barbell-bench-press',
      ]);
    });

    it('lists the names starting with the query first', () => {
      const found = db.exercises.search({ q: 'barre', limit: 20 });
      expect(found.map((summary) => summary.slug)).toEqual([
        'lying-triceps-extension',
        'bench-press',
        'barbell-squat',
      ]);
      // The English name counts too: « Bench Press » starts with « bench ».
      expect(db.exercises.search({ q: 'bench', limit: 20 }).map((s) => s.slug)).toEqual([
        'bench-press',
        'close-grip-barbell-bench-press',
      ]);
    });

    it('finds by muscle, the main muscle first, in French or English', () => {
      const found = db.exercises.search({ q: undefined, muscle: 'Pectoraux', limit: 20 });
      expect(found.map((summary) => summary.slug)).toEqual([
        'bench-press',
        'push-ups',
        'close-grip-barbell-bench-press',
      ]);
      expect(db.exercises.search({ muscle: 'glutaeus', limit: 20 }).map((s) => s.slug)).toEqual([
        'barbell-squat',
      ]);
    });

    it('finds by equipment, in French or English', () => {
      expect(db.exercises.search({ equipment: 'poids du corps', limit: 20 })).toHaveLength(1);
      expect(db.exercises.search({ equipment: 'barbell', limit: 20 })).toHaveLength(3);
      expect(db.exercises.search({ equipment: 'barre', limit: 20 })).toHaveLength(4);
    });

    it('keeps the entries matching every criterion', () => {
      const found = db.exercises.search({ q: 'developpe', muscle: 'triceps', limit: 20 });
      expect(found.map((summary) => summary.slug)).toEqual([
        'close-grip-barbell-bench-press',
        'bench-press',
      ]);
    });

    it('stops at the limit', () => {
      expect(db.exercises.search({ equipment: 'barre', limit: 2 })).toHaveLength(2);
    });

    it('answers summaries: whether there are drawings, not their paths', () => {
      const [found] = db.exercises.search({ q: 'pompes', limit: 20 });
      expect(found).toEqual({
        id: pushUps.exercise.id,
        slug: 'push-ups',
        name: 'Pompes',
        translated: true,
        primaryMuscles: ['pectoraux'],
        equipment: ['poids du corps'],
        level: null,
        source: 'everkinetic',
        hasImages: false,
      });
      expect(db.exercises.search({ q: 'squat', limit: 20 })[0]?.hasImages).toBe(true);
    });

    it('lists the entries with drawings before those without, at the same rank (#394)', () => {
      const diamond = entry('diamond-push-ups', {
        name: 'Pompes diamant',
        primaryMuscles: ['triceps'],
        equipment: ['poids du corps'],
      });
      db.exercises.save([diamond]);
      // Both names start with « pompes »: by name alone, « Pompes » (no drawing) would come first.
      expect(db.exercises.search({ q: 'pompes', limit: 20 }).map((s) => s.slug)).toEqual([
        'diamond-push-ups',
        'push-ups',
      ]);
      // A better rank still comes first: the drawings only part entries of the same rank.
      expect(db.exercises.search({ muscle: 'pectoraux', limit: 20 }).map((s) => s.slug)).toEqual([
        'bench-press',
        'push-ups',
        'close-grip-barbell-bench-press',
      ]);
    });

    it('ignores the wildcards of LIKE', () => {
      // Read as wildcards, each pattern would match: « quadriceps » for the muscle, « barre »
      // for the equipment, whose criterion is one phrase (a name is searched word by word).
      expect(db.exercises.search({ muscle: 'quadri%ps', limit: 20 })).toEqual([]);
      expect(db.exercises.search({ muscle: 'q_adriceps', limit: 20 })).toEqual([]);
      expect(db.exercises.search({ equipment: 'b%e', limit: 20 })).toEqual([]);
      expect(db.exercises.search({ equipment: 'ba_re', limit: 20 })).toEqual([]);
      expect(db.exercises.search({ q: 'squat%', limit: 20 }).map((s) => s.slug)).toEqual([
        'barbell-squat',
      ]);
    });

    it('finds nothing for a query made of punctuation only', () => {
      expect(db.exercises.search({ q: '-- ?', limit: 20 })).toEqual([]);
    });
  });

  describe('image', () => {
    it('gives the path of the start (0) or the end (1) drawing', () => {
      db.exercises.save([squat, pushUps]);
      expect(db.exercises.imagePath(squat.exercise.id, 0)).toBe(
        'exercises/barbell-squat-start.svg',
      );
      expect(db.exercises.imagePath(squat.exercise.id, 1)).toBe('exercises/barbell-squat-end.svg');
      expect(db.exercises.imagePath(pushUps.exercise.id, 0)).toBeUndefined();
      expect(db.exercises.imagePath('00000000-0000-4000-8000-0000000000ff', 0)).toBeUndefined();
    });
  });
});

describe('the migration that lets free-exercise-db in', () => {
  let folder: string;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-migrations-'));
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('keeps the entries of a base migrated before it, and the slug unique', () => {
    // The migrations up to the one before: a copy of the folder, its journal cut there.
    fs.cpSync(migrationsFolder, folder, { recursive: true });
    const journalFile = path.join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8')) as {
      entries: { tag: string }[];
    };
    const at = journal.entries.findIndex((item) => item.tag === '0022_exercises_free_exercise_db');
    expect(at).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, at);
    fs.writeFileSync(journalFile, JSON.stringify(journal));
    const sqlite = new Database(':memory:');
    try {
      const db = drizzle(sqlite, { schema });
      migrate(db, { migrationsFolder: folder });
      const before = createExerciseStore(db);
      before.save([benchPress]);
      migrate(db, { migrationsFolder });
      const after = createExerciseStore(db);
      expect(after.get(benchPress.exercise.id)).toEqual(benchPress.exercise);
      expect(() => {
        after.save([{ ...squat, exercise: { ...squat.exercise, slug: 'bench-press' } }]);
      }).toThrow();
    } finally {
      sqlite.close();
    }
  });
});
