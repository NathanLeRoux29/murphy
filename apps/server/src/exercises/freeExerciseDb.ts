import { cleanLine, trainingExerciseSchema, type TrainingExercise } from '@murphy/shared';
import { z } from 'zod';
import type { ExerciseEntry } from '../db/exercises.js';
import { ImportError, exerciseIdFor, lineSchema, type CatalogDrawing } from './everkinetic.js';

/*
 * The stretches of free-exercise-db (github.com/yuhonas/free-exercise-db, in the public domain
 * under the Unlicense), as `exercises:import` reads them: its `dist/exercises.json`, of which only
 * the exercises of the `stretching` category are kept, the French of
 * `data/free-exercise-db.fr.json` over it, and the two photos of each one,
 * `exercises/<id>/0.jpg` (the start) and `exercises/<id>/1.jpg` (the end).
 */

/** The license of every stretch of free-exercise-db, and of its French adaptation. */
export const FREE_EXERCISE_DB_LICENSE = 'Unlicense';

/** The name of the source in the messages of the import. */
const LABEL = 'free-exercise-db';

/** The only category imported. */
const STRETCHING = 'stretching';

/** An entry of `dist/exercises.json` of any category: only its category is read first. */
const anyEntrySchema = z.looseObject({ category: z.string() });

/** A stretch of `dist/exercises.json`, the fields the import reads; the others are left. */
const stretchEntrySchema = z.object({
  id: z
    .string()
    .max(70)
    .regex(/^[A-Za-z0-9_-]+$/),
  name: z.string(),
  level: z.enum(['beginner', 'intermediate', 'expert']),
  equipment: z.string().nullable(),
  primaryMuscles: z.array(z.string()),
  secondaryMuscles: z.array(z.string()),
  instructions: z.array(z.string()),
  images: z.array(z.string()),
});

type StretchEntry = z.infer<typeof stretchEntrySchema>;

/**
 * The French of one stretch: its name, its steps and, when the source says only « other », the
 * equipment it needs.
 */
const stretchTranslationSchema = z.strictObject({
  name: lineSchema,
  steps: z.array(lineSchema),
  equipment: z.array(lineSchema).optional(),
});

/**
 * `data/free-exercise-db.fr.json`: the French of the muscles and of the equipment, by their
 * English name, and of the stretches, by their id in free-exercise-db. An id missing stays English.
 */
export const stretchTranslationsSchema = z.object({
  license: z.literal(FREE_EXERCISE_DB_LICENSE),
  muscles: z.record(z.string(), lineSchema),
  equipment: z.record(z.string(), lineSchema),
  exercises: z.record(z.string().regex(/^[A-Za-z0-9_-]+$/), stretchTranslationSchema),
});

export type StretchTranslations = z.infer<typeof stretchTranslationsSchema>;

/** The equipment free-exercise-db gives when it names none: left out. */
const UNNAMED_EQUIPMENT = 'other';

/** The level of free-exercise-db as the catalog says it. */
const LEVELS: Readonly<Record<StretchEntry['level'], NonNullable<TrainingExercise['level']>>> = {
  beginner: 'beginner',
  intermediate: 'intermediate',
  expert: 'advanced',
};

/**
 * The slug of a stretch: its id lowercased, its words joined by dashes, after `fedb-` so that it
 * never meets one of Everkinetic (both have an `ankle-circles`).
 */
export function stretchSlugFor(id: string): string {
  const words = id.toLowerCase().split(/[^a-z0-9]+/u);
  return `fedb-${words.filter((word) => word !== '').join('-')}`;
}

/** Terms (muscles, equipment) lowercased, in French when the table has them, each one once. */
function terms(english: readonly string[], french: Record<string, string>): string[] {
  const keys = english.map((term) => cleanLine(term).toLowerCase()).filter((term) => term !== '');
  return [...new Set(keys.map((term) => french[term] ?? term))];
}

/** The two photos of a stretch, in the repository; anything else refused. */
function photosOf(entry: StretchEntry): [string, string] {
  const [start, end] = entry.images;
  if (entry.images.length !== 2 || start !== `${entry.id}/0.jpg` || end !== `${entry.id}/1.jpg`) {
    throw new ImportError(`${LABEL} : photos inattendues pour ${entry.id}.`);
  }
  return [`exercises/${start}`, `exercises/${end}`];
}

/** A stretch of `dist/exercises.json` read, or the whole file refused. */
function parseStretches(upstream: unknown): StretchEntry[] {
  const all = z.array(anyEntrySchema).safeParse(upstream);
  const stretches = all.success
    ? z
        .array(stretchEntrySchema)
        .safeParse(all.data.filter((entry) => entry.category === STRETCHING))
    : undefined;
  if (stretches?.success !== true) {
    throw new ImportError(`${LABEL} : le fichier des exercices n'a pas la forme attendue.`);
  }
  return stretches.data;
}

/**
 * The stretches of the catalog, from `dist/exercises.json` (`upstream`) and the French file, and
 * the photos to fetch. An id given twice keeps its first entry. Every entry passes the shared
 * schema, or the whole catalog is refused.
 */
export function buildStretches(
  upstream: unknown,
  translations: StretchTranslations,
): { entries: ExerciseEntry[]; photos: CatalogDrawing[] } {
  const entries: ExerciseEntry[] = [];
  const photos: CatalogDrawing[] = [];
  const seen = new Set<string>();
  for (const source of parseStretches(upstream)) {
    if (seen.has(source.id)) continue;
    seen.add(source.id);
    const slug = stretchSlugFor(source.id);
    const french = translations.exercises[source.id];
    const [startPhoto, endPhoto] = photosOf(source);
    const images = { start: `exercises/${slug}-start.jpg`, end: `exercises/${slug}-end.jpg` };
    const equipment = (source.equipment === null ? [] : [source.equipment]).filter(
      (item) => item.toLowerCase() !== UNNAMED_EQUIPMENT,
    );
    const primary = terms(source.primaryMuscles, {});
    const english = {
      name: cleanLine(source.name),
      primaryMuscles: primary,
      secondaryMuscles: terms(source.secondaryMuscles, {}).filter((m) => !primary.includes(m)),
      equipment: terms(equipment, {}),
    };
    const primaryMuscles = terms(source.primaryMuscles, translations.muscles);
    const exercise = trainingExerciseSchema.safeParse({
      id: exerciseIdFor(slug),
      slug,
      name: french?.name ?? english.name,
      translated: french !== undefined,
      primaryMuscles,
      secondaryMuscles: terms(source.secondaryMuscles, translations.muscles).filter(
        (muscle) => !primaryMuscles.includes(muscle),
      ),
      equipment: french?.equipment ?? terms(equipment, translations.equipment),
      level: LEVELS[source.level],
      source: 'free-exercise-db',
      steps: french?.steps ?? source.instructions.map(cleanLine).filter((step) => step !== ''),
      mistakes: [],
      images,
      license: FREE_EXERCISE_DB_LICENSE,
    });
    if (!exercise.success) {
      throw new ImportError(`${LABEL} : l'exercice ${slug} est invalide.`);
    }
    entries.push({ exercise: exercise.data, english });
    photos.push(
      { source: startPhoto, target: images.start },
      { source: endPhoto, target: images.end },
    );
  }
  return { entries, photos };
}
