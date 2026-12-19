import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAX_TRAINING_SHORT_TEXT_LENGTH, trainingExerciseSchema } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import {
  EVERKINETIC_LICENSE,
  catalogLockSchema,
  everkineticLockSchema,
  exerciseIdFor,
  exerciseTranslationsSchema,
} from './everkinetic';
import {
  FREE_EXERCISE_DB_LICENSE,
  stretchSlugFor,
  stretchTranslationsSchema,
} from './freeExerciseDb';

/** The files `exercises:import` reads, kept in Git: checked here, never downloaded. */
function readData(name: string): unknown {
  return JSON.parse(
    fs.readFileSync(fileURLToPath(new URL(`../../data/${name}`, import.meta.url)), 'utf8'),
  );
}

const length = (text: string) => Array.from(text).length;

describe('data/everkinetic.lock.json', () => {
  it('pins a commit and a sum for the catalog and for each drawing, under dist/ only', () => {
    const lock = everkineticLockSchema.parse(readData('everkinetic.lock.json'));
    expect(lock.repository).toBe('everkinetic/data');
    expect(lock.files['dist/exercises.json']).toMatch(/^[0-9a-f]{64}$/);
    const drawings = Object.keys(lock.files).filter((file) => file !== 'dist/exercises.json');
    expect(drawings.length).toBeGreaterThan(500);
    for (const file of drawings) {
      expect(file).toMatch(/^dist\/svg\/\d{4}-(?:relaxation|tension)\.svg$/);
    }
  });
});

describe('data/exercises.fr.json', () => {
  const translations = exerciseTranslationsSchema.parse(readData('exercises.fr.json'));

  it('translates the whole catalog, within the limits of the shared schema', () => {
    const entries = Object.entries(translations.exercises);
    expect(entries.length).toBeGreaterThan(280);
    for (const [slug, entry] of entries) {
      // The French texts, in an entry of the catalog as the import builds it: the shared schema
      // holds every limit (lengths, how many steps and mistakes).
      const exercise = {
        id: exerciseIdFor(slug),
        slug,
        name: entry.name,
        translated: true,
        primaryMuscles: [],
        secondaryMuscles: [],
        equipment: [],
        level: null,
        source: 'everkinetic',
        steps: entry.steps,
        mistakes: entry.mistakes,
        images: null,
        license: EVERKINETIC_LICENSE,
      };
      const parsed = trainingExerciseSchema.safeParse(exercise);
      expect(parsed.success, slug).toBe(true);
      // Clean already: the schema changed nothing.
      expect(parsed.data, slug).toEqual(exercise);
      expect(entry.steps.length, slug).toBeGreaterThan(0);
    }
  });

  it('gives every exercise its own short name, 70 characters at most', () => {
    const names = Object.values(translations.exercises).map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(length(name), name).toBeLessThanOrEqual(70);
  });

  it('names the muscles and the equipment in short French', () => {
    for (const term of [
      ...Object.values(translations.muscles),
      ...Object.values(translations.equipment),
    ]) {
      expect(length(term)).toBeLessThanOrEqual(MAX_TRAINING_SHORT_TEXT_LENGTH);
    }
    expect(translations.muscles['pectoralis major']).toBe('pectoraux');
    expect(translations.equipment['dumbbell']).toBe('haltères');
  });
});

describe('data/free-exercise-db.lock.json', () => {
  it('pins a commit and a sum for the catalog and for the two photos of each stretch', () => {
    const lock = catalogLockSchema.parse(readData('free-exercise-db.lock.json'));
    expect(lock.repository).toBe('yuhonas/free-exercise-db');
    expect(lock.files['dist/exercises.json']).toMatch(/^[0-9a-f]{64}$/);
    const photos = Object.keys(lock.files).filter((file) => file !== 'dist/exercises.json');
    expect(photos).toHaveLength(2 * 123);
    for (const file of photos) expect(file).toMatch(/^exercises\/[A-Za-z0-9_-]+\/[01]\.jpg$/);
  });
});

describe('data/free-exercise-db.fr.json', () => {
  const translations = stretchTranslationsSchema.parse(readData('free-exercise-db.fr.json'));
  const lock = catalogLockSchema.parse(readData('free-exercise-db.lock.json'));

  it('translates every stretch the lock pins, within the limits of the shared schema', () => {
    const ids = Object.keys(lock.files)
      .filter((file) => file.endsWith('/0.jpg'))
      .map((file) => file.split('/')[1]);
    expect(Object.keys(translations.exercises).sort()).toEqual(ids.sort());
    for (const [id, entry] of Object.entries(translations.exercises)) {
      const slug = stretchSlugFor(id);
      const exercise = {
        id: exerciseIdFor(slug),
        slug,
        name: entry.name,
        translated: true,
        primaryMuscles: [],
        secondaryMuscles: [],
        equipment: entry.equipment ?? [],
        level: null,
        source: 'free-exercise-db',
        steps: entry.steps,
        mistakes: [],
        images: { start: `exercises/${slug}-start.jpg`, end: `exercises/${slug}-end.jpg` },
        license: FREE_EXERCISE_DB_LICENSE,
      };
      const parsed = trainingExerciseSchema.safeParse(exercise);
      expect(parsed.success, id).toBe(true);
      expect(parsed.data, id).toEqual(exercise);
      expect(entry.steps.length, id).toBeGreaterThan(0);
    }
  });

  it('gives every stretch its own short name, none of Everkinetic', () => {
    const everkinetic = exerciseTranslationsSchema.parse(readData('exercises.fr.json'));
    const taken = new Set(Object.values(everkinetic.exercises).map((entry) => entry.name));
    const names = Object.values(translations.exercises).map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(length(name), name).toBeLessThanOrEqual(70);
      expect(taken.has(name), name).toBe(false);
    }
  });

  it('names the muscles and the equipment in short French, as Everkinetic does', () => {
    const terms = [
      ...Object.values(translations.muscles),
      ...Object.values(translations.equipment),
      ...Object.values(translations.exercises).flatMap((entry) => entry.equipment ?? []),
    ];
    for (const term of terms) {
      expect(length(term)).toBeLessThanOrEqual(MAX_TRAINING_SHORT_TEXT_LENGTH);
    }
    expect(translations.muscles['hamstrings']).toBe('ischio-jambiers');
    expect(translations.equipment['body only']).toBe('poids du corps');
  });
});
