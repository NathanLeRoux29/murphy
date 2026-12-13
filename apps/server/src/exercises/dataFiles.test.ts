import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  MAX_TRAINING_EXERCISE_STEP_LENGTH,
  MAX_TRAINING_SHORT_TEXT_LENGTH,
  MAX_TRAINING_TITLE_LENGTH,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { everkineticLockSchema, exerciseTranslationsSchema } from './everkinetic';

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
      expect(length(entry.name), slug).toBeLessThanOrEqual(MAX_TRAINING_TITLE_LENGTH);
      expect(entry.steps.length, slug).toBeGreaterThan(0);
      expect(entry.steps.length, slug).toBeLessThanOrEqual(20);
      expect(entry.mistakes.length, slug).toBeLessThanOrEqual(10);
      for (const text of [...entry.steps, ...entry.mistakes]) {
        expect(length(text), slug).toBeLessThanOrEqual(MAX_TRAINING_EXERCISE_STEP_LENGTH);
      }
    }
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
