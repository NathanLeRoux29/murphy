import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAX_TRAINING_SHORT_TEXT_LENGTH, trainingExerciseSchema } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import {
  EVERKINETIC_LICENSE,
  everkineticLockSchema,
  exerciseIdFor,
  exerciseTranslationsSchema,
} from './everkinetic';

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
