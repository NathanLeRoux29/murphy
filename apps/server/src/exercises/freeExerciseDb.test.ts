import { describe, expect, it } from 'vitest';
import { fakeFreeExerciseDbEntries } from '../../test/fakeFreeExerciseDb.js';
import { ImportError, exerciseIdFor } from './everkinetic';
import {
  FREE_EXERCISE_DB_LICENSE,
  buildStretches,
  stretchSlugFor,
  stretchTranslationsSchema,
  type StretchTranslations,
} from './freeExerciseDb';

const translations: StretchTranslations = {
  license: 'Unlicense',
  muscles: {
    'lower back': 'bas du dos (lombaires)',
    'middle back': 'milieu du dos',
    traps: 'trapèzes',
    lats: 'dos (grand dorsal)',
  },
  equipment: { 'body only': 'poids du corps' },
  exercises: {
    Cat_Stretch: {
      name: 'Étirement du chat',
      steps: ['Mets-toi à quatre pattes.', 'Tiens 15 secondes.'],
    },
  },
};

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof ImportError) return error.message;
    throw error;
  }
  throw new Error('Not refused.');
}

describe('stretchSlugFor', () => {
  it('turns an id of free-exercise-db into a slug of its own, apart from Everkinetic', () => {
    expect(stretchSlugFor('Cat_Stretch')).toBe('fedb-cat-stretch');
    expect(stretchSlugFor('90_90_Hamstring')).toBe('fedb-90-90-hamstring');
    expect(stretchSlugFor('Anterior_Tibialis-SMR')).toBe('fedb-anterior-tibialis-smr');
    expect(stretchSlugFor('Hip_Circles_prone')).toBe('fedb-hip-circles-prone');
  });
});

describe('buildStretches', () => {
  it('keeps the stretches only, the first of an id given twice', () => {
    const { entries } = buildStretches(fakeFreeExerciseDbEntries(), translations);
    expect(entries.map((entry) => entry.exercise.slug)).toEqual([
      'fedb-cat-stretch',
      'fedb-overhead-lat',
    ]);
  });

  it('takes the French texts, muscles and equipment of a translated stretch', () => {
    const [cat] = buildStretches(fakeFreeExerciseDbEntries(), translations).entries;
    expect(cat).toEqual({
      exercise: {
        id: exerciseIdFor('fedb-cat-stretch'),
        slug: 'fedb-cat-stretch',
        name: 'Étirement du chat',
        translated: true,
        primaryMuscles: ['bas du dos (lombaires)'],
        // A secondary muscle that is also the main one is said once.
        secondaryMuscles: ['milieu du dos', 'trapèzes'],
        equipment: ['poids du corps'],
        level: 'beginner',
        source: 'free-exercise-db',
        steps: ['Mets-toi à quatre pattes.', 'Tiens 15 secondes.'],
        mistakes: [],
        images: {
          start: 'exercises/fedb-cat-stretch-start.jpg',
          end: 'exercises/fedb-cat-stretch-end.jpg',
        },
        license: FREE_EXERCISE_DB_LICENSE,
      },
      english: {
        name: 'Cat Stretch',
        primaryMuscles: ['lower back'],
        secondaryMuscles: ['middle back', 'traps'],
        equipment: ['body only'],
      },
    });
  });

  it('keeps the English of a stretch without translation, and an expert one as advanced', () => {
    const [, lat] = buildStretches(fakeFreeExerciseDbEntries(), translations).entries;
    expect(lat?.exercise).toMatchObject({
      name: 'Overhead Lat',
      translated: false,
      level: 'advanced',
      primaryMuscles: ['dos (grand dorsal)'],
      secondaryMuscles: ['triceps'],
      // « other » says nothing of the equipment: left out.
      equipment: [],
      steps: ['Sit upright on the floor.', 'Hold for 10-20 seconds.'],
    });
    expect(lat?.english?.equipment).toEqual([]);
  });

  it('takes the equipment a translation names, in the place of the one given', () => {
    const named: StretchTranslations = {
      ...translations,
      exercises: {
        Overhead_Lat: {
          name: 'Étirement du grand dorsal à deux',
          steps: ['Assieds-toi.'],
          equipment: ['partenaire'],
        },
      },
    };
    const [, lat] = buildStretches(fakeFreeExerciseDbEntries(), named).entries;
    expect(lat?.exercise.equipment).toEqual(['partenaire']);
  });

  it('fetches the two photos of each stretch: 0 is the start, 1 the end', () => {
    const { photos } = buildStretches(fakeFreeExerciseDbEntries(), translations);
    expect(photos).toEqual([
      { source: 'exercises/Cat_Stretch/0.jpg', target: 'exercises/fedb-cat-stretch-start.jpg' },
      { source: 'exercises/Cat_Stretch/1.jpg', target: 'exercises/fedb-cat-stretch-end.jpg' },
      { source: 'exercises/Overhead_Lat/0.jpg', target: 'exercises/fedb-overhead-lat-start.jpg' },
      { source: 'exercises/Overhead_Lat/1.jpg', target: 'exercises/fedb-overhead-lat-end.jpg' },
    ]);
  });

  it('refuses photos other than the two of the stretch itself', () => {
    for (const images of [
      ['Cat_Stretch/0.jpg'],
      ['Cat_Stretch/0.jpg', 'Other/1.jpg'],
      ['Cat_Stretch/0.jpg', 'Cat_Stretch/1.png'],
      ['Cat_Stretch/1.jpg', 'Cat_Stretch/0.jpg'],
    ]) {
      const [cat] = fakeFreeExerciseDbEntries();
      expect(refusal(() => buildStretches([{ ...cat, images }], translations))).toBe(
        'free-exercise-db : photos inattendues pour Cat_Stretch.',
      );
    }
  });

  it('refuses a file that is not the catalog of free-exercise-db', () => {
    const [cat] = fakeFreeExerciseDbEntries();
    for (const upstream of [
      {},
      [{ id: 'x' }],
      [{ ...cat, id: '../Cat' }],
      [{ ...cat, level: 'unknown' }],
    ]) {
      expect(refusal(() => buildStretches(upstream, translations))).toBe(
        "free-exercise-db : le fichier des exercices n'a pas la forme attendue.",
      );
    }
  });

  it('refuses a stretch the shared schema refuses', () => {
    const [, , lat] = fakeFreeExerciseDbEntries();
    expect(
      refusal(() => buildStretches([{ ...lat, instructions: ['x'.repeat(801)] }], translations)),
    ).toBe("free-exercise-db : l'exercice fedb-overhead-lat est invalide.");
  });
});

describe('stretchTranslationsSchema', () => {
  it('wants clean lines, and the license of free-exercise-db', () => {
    expect(stretchTranslationsSchema.safeParse(translations).success).toBe(true);
    expect(stretchTranslationsSchema.safeParse({ ...translations, license: 'MIT' }).success).toBe(
      false,
    );
    const dirty = {
      ...translations,
      exercises: { Cat_Stretch: { name: ' Chat ', steps: [] } },
    };
    expect(stretchTranslationsSchema.safeParse(dirty).success).toBe(false);
  });
});
