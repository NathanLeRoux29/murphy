import {
  trainingExerciseSchema,
  trainingExerciseSummarySchema,
  type TrainingExercise,
  type TrainingExerciseSummary,
} from '@murphy/shared';
import { and, count, eq, like, or, type SQL } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { readJson } from './json';
import { exercises } from './schema';

/**
 * An entry of the catalog as it is saved: the entry itself, and its English name, muscles and
 * equipment (`null` for an entry Murphy added), which the search reads too.
 */
export interface ExerciseEntry {
  exercise: TrainingExercise;
  english: {
    name: string;
    primaryMuscles: readonly string[];
    secondaryMuscles: readonly string[];
    equipment: readonly string[];
  } | null;
}

/** A search in the catalog: one criterion at least, the query schema checked it. */
interface ExerciseSearch {
  q?: string | undefined;
  muscle?: string | undefined;
  equipment?: string | undefined;
  limit: number;
}

/** The drawing of the start (`0`) or of the end (`1`) of an exercise. */
type ExerciseImagePosition = 0 | 1;

export interface ExerciseStore {
  /** How many entries the catalog holds. */
  count(): number;
  /** An entry, `undefined` when there is none or when its row no longer reads as one. */
  get(id: string): TrainingExercise | undefined;
  /**
   * The entries matching every criterion given, without case nor accents, in French or English:
   * each word of `q` in a name, `muscle` in a muscle, `equipment` in a thing of the equipment.
   * The names starting with `q` come first, then the entries whose main muscle matches; at the
   * same rank, those with drawings first, then by name; `limit` at most.
   */
  search(query: ExerciseSearch): TrainingExerciseSummary[];
  /** The path of a drawing, relative to the data folder; `undefined` when there is none. */
  imagePath(id: string, position: ExerciseImagePosition): string | undefined;
  /**
   * Saves entries, each one replacing the entry of the same id: all of them or none, refused
   * whole when one does not pass the shared schema.
   */
  save(entries: readonly ExerciseEntry[]): void;
}

/**
 * A text as the search compares it: lowercase, the accents removed by NFD, every run of what is
 * not a letter nor a digit made one space. `%` and `_` never survive it: the patterns of LIKE
 * built from it hold no wildcard of their own.
 */
export function exerciseSearchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Texts joined into one key, apart: a word never runs from one text into the next. */
/**
 * The category of every entry of free-exercise-db, added to its name for the search alone: its
 * stretches are found by « étirement » or « stretch », even those whose name says neither
 * (« Sauts de grenouille »). Plural, so that both the singular and the plural match.
 */
const STRETCH_TERMS = ['étirements', 'stretching'];

function keyOf(texts: readonly string[]): string {
  return texts
    .map(exerciseSearchKey)
    .filter((key) => key !== '')
    .join(' | ');
}

type ExerciseRow = typeof exercises.$inferSelect;

function toExercise(row: ExerciseRow): TrainingExercise | undefined {
  const parsed = trainingExerciseSchema.safeParse({
    id: row.id,
    slug: row.slug,
    name: row.name,
    translated: row.translated,
    primaryMuscles: readJson(row.primaryMuscles),
    secondaryMuscles: readJson(row.secondaryMuscles),
    equipment: readJson(row.equipment),
    level: row.level,
    source: row.source,
    steps: readJson(row.steps),
    mistakes: readJson(row.mistakes),
    images:
      row.imageStart === null || row.imageEnd === null
        ? null
        : { start: row.imageStart, end: row.imageEnd },
    license: row.license,
  });
  return parsed.success ? parsed.data : undefined;
}

function toSummary(row: ExerciseRow): TrainingExerciseSummary | undefined {
  const parsed = trainingExerciseSummarySchema.safeParse({
    id: row.id,
    slug: row.slug,
    name: row.name,
    translated: row.translated,
    primaryMuscles: readJson(row.primaryMuscles),
    equipment: readJson(row.equipment),
    level: row.level,
    source: row.source,
    hasImages: row.imageStart !== null,
  });
  return parsed.success ? parsed.data : undefined;
}

/** Whether `key` holds a text starting with `start` (texts are apart, ` | ` between them). */
function startsAText(key: string, start: string): boolean {
  return key.split(' | ').some((text) => text.startsWith(start));
}

export function createExerciseStore(db: DrizzleDb): ExerciseStore {
  function toRow(entry: ExerciseEntry): ExerciseRow {
    const exercise = trainingExerciseSchema.parse(entry.exercise);
    const { english } = entry;
    return {
      id: exercise.id,
      slug: exercise.slug,
      name: exercise.name,
      translated: exercise.translated,
      steps: JSON.stringify(exercise.steps),
      mistakes: JSON.stringify(exercise.mistakes),
      primaryMuscles: JSON.stringify(exercise.primaryMuscles),
      secondaryMuscles: JSON.stringify(exercise.secondaryMuscles),
      equipment: JSON.stringify(exercise.equipment),
      level: exercise.level,
      imageStart: exercise.images?.start ?? null,
      imageEnd: exercise.images?.end ?? null,
      source: exercise.source,
      license: exercise.license,
      nameKey: keyOf([
        exercise.name,
        ...(english === null ? [] : [english.name]),
        ...(exercise.source === 'free-exercise-db' ? STRETCH_TERMS : []),
      ]),
      primaryMusclesKey: keyOf([...exercise.primaryMuscles, ...(english?.primaryMuscles ?? [])]),
      secondaryMusclesKey: keyOf([
        ...exercise.secondaryMuscles,
        ...(english?.secondaryMuscles ?? []),
      ]),
      equipmentKey: keyOf([...exercise.equipment, ...(english?.equipment ?? [])]),
    };
  }

  return {
    count() {
      return db.select({ n: count() }).from(exercises).get()?.n ?? 0;
    },

    get(id) {
      const row = db.select().from(exercises).where(eq(exercises.id, id)).get();
      return row === undefined ? undefined : toExercise(row);
    },

    search({ q, muscle, equipment, limit }) {
      const words = q === undefined ? [] : exerciseSearchKey(q).split(' ');
      const muscleKey = muscle === undefined ? undefined : exerciseSearchKey(muscle);
      const equipmentKey = equipment === undefined ? undefined : exerciseSearchKey(equipment);
      // A criterion given but empty once compared (punctuation only) matches nothing.
      if ([...words, muscleKey, equipmentKey].includes('')) return [];
      const conditions: SQL[] = words.map((word) => like(exercises.nameKey, `%${word}%`));
      if (muscleKey !== undefined) {
        const pattern = `%${muscleKey}%`;
        const either = or(
          like(exercises.primaryMusclesKey, pattern),
          like(exercises.secondaryMusclesKey, pattern),
        );
        if (either !== undefined) conditions.push(either);
      }
      if (equipmentKey !== undefined)
        conditions.push(like(exercises.equipmentKey, `%${equipmentKey}%`));
      if (conditions.length === 0) return [];
      const rows = db
        .select()
        .from(exercises)
        .where(and(...conditions))
        .all();
      const phrase = words.join(' ');
      const rank = (row: ExerciseRow) =>
        (phrase !== '' && !startsAText(row.nameKey, phrase) ? 2 : 0) +
        (muscleKey !== undefined && !row.primaryMusclesKey.includes(muscleKey) ? 1 : 0);
      // At the same rank, an entry with its drawings first: Murphy plans only those (#394).
      const undrawn = (row: ExerciseRow) => (row.imageStart === null ? 1 : 0);
      const byName = new Intl.Collator('fr', { sensitivity: 'base' });
      return rows
        .map((row) => ({ row, rank: rank(row) }))
        .sort(
          (a, b) =>
            a.rank - b.rank ||
            undrawn(a.row) - undrawn(b.row) ||
            byName.compare(a.row.name, b.row.name),
        )
        .map(({ row }) => toSummary(row))
        .filter((summary) => summary !== undefined)
        .slice(0, limit);
    },

    imagePath(id, position) {
      const row = db
        .select({ start: exercises.imageStart, end: exercises.imageEnd })
        .from(exercises)
        .where(eq(exercises.id, id))
        .get();
      return (position === 0 ? row?.start : row?.end) ?? undefined;
    },

    save(entries) {
      const rows = entries.map(toRow);
      db.transaction((tx) => {
        for (const row of rows) {
          tx.insert(exercises)
            .values(row)
            .onConflictDoUpdate({ target: exercises.id, set: row })
            .run();
        }
      });
    },
  };
}
