import type { CatalogLock } from '../src/exercises/everkinetic.js';
import { sha256 } from './fakeEverkinetic.js';
import { EXIF_WITH_GPS, JFIF, buildJpeg } from './jpeg.js';

/*
 * A small fake free-exercise-db, never downloaded: its `dist/exercises.json` (two stretches, one
 * of them given twice and one without translation, and an exercise of another category, which
 * the import leaves), and the two photos of each stretch, tiny JPEGs built byte by byte with an
 * EXIF segment the import must remove.
 */

/** The entries of the fake catalog, as free-exercise-db writes them. */
export function fakeFreeExerciseDbEntries(): Record<string, unknown>[] {
  return [
    {
      name: 'Cat Stretch',
      force: 'static',
      level: 'beginner',
      mechanic: 'isolation',
      equipment: 'body only',
      primaryMuscles: ['lower back'],
      secondaryMuscles: ['middle back', 'traps', 'lower back'],
      instructions: [
        'Position yourself on the floor on your hands and knees.',
        'Hold for 15 seconds.',
      ],
      category: 'stretching',
      images: ['Cat_Stretch/0.jpg', 'Cat_Stretch/1.jpg'],
      id: 'Cat_Stretch',
    },
    {
      name: 'Barbell Curl',
      force: 'pull',
      level: 'beginner',
      mechanic: 'isolation',
      equipment: 'barbell',
      primaryMuscles: ['biceps'],
      secondaryMuscles: [],
      instructions: ['Curl the bar.'],
      category: 'strength',
      images: ['Barbell_Curl/0.jpg', 'Barbell_Curl/1.jpg'],
      id: 'Barbell_Curl',
    },
    {
      name: 'Overhead  Lat',
      force: 'static',
      level: 'expert',
      mechanic: 'isolation',
      equipment: 'other',
      primaryMuscles: ['lats'],
      secondaryMuscles: ['triceps'],
      instructions: ['Sit upright on the floor.', '  ', 'Hold for 10-20 seconds.'],
      category: 'stretching',
      images: ['Overhead_Lat/0.jpg', 'Overhead_Lat/1.jpg'],
      id: 'Overhead_Lat',
    },
    {
      name: 'Cat Stretch (again)',
      force: 'static',
      level: 'beginner',
      mechanic: 'isolation',
      equipment: 'body only',
      primaryMuscles: ['lower back'],
      secondaryMuscles: [],
      instructions: ['Again.'],
      category: 'stretching',
      images: ['Cat_Stretch/0.jpg', 'Cat_Stretch/1.jpg'],
      id: 'Cat_Stretch',
    },
  ];
}

/** The photos of the fake stretches, by their path in the repository. */
const PHOTOS = ['Cat_Stretch', 'Overhead_Lat'].flatMap((id) =>
  [0, 1].map((n) => `exercises/${id}/${String(n)}.jpg`),
);

/** A photo of the fake catalog, its EXIF segment included: each one its own size. */
function photo(file: string): Buffer {
  const index = PHOTOS.indexOf(file);
  return buildJpeg({ width: 850 + index, height: 567, before: [JFIF, EXIF_WITH_GPS] });
}

/** A file of the fake repository, by its path there. */
export function fakeFreeExerciseDbFile(file: string): Buffer {
  if (file === 'dist/exercises.json') {
    return Buffer.from(JSON.stringify(fakeFreeExerciseDbEntries()));
  }
  if (PHOTOS.includes(file)) return photo(file);
  throw new Error(`Not a file of the fake catalog: ${file}`);
}

/** The lock of the fake catalog: the right sums of its files. */
export function fakeFreeExerciseDbLock(): CatalogLock {
  return {
    repository: 'yuhonas/free-exercise-db',
    commit: '55d96380dc984af875228fb4ba576855584e67d9',
    files: Object.fromEntries(
      ['dist/exercises.json', ...PHOTOS].map((file) => [
        file,
        sha256(fakeFreeExerciseDbFile(file)),
      ]),
    ),
  };
}
