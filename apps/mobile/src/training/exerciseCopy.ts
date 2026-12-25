import {
  trainingExerciseSchema,
  type TrainingActiveProgramResponse,
  type TrainingExercise,
} from '@murphy/shared';
import { Directory, File, Paths } from 'expo-file-system';
import { z } from 'zod';

import { exercisesApi } from '../api';
import { safeDrawing, type ExercisesClient } from '../api/exercises';
import { useSettingsStore } from '../settings/store';

/**
 * The sheets of the exercises of the current week kept on the phone (#463, part B): the entry of
 * the catalog, its two drawings (SVG text, checked as a drawing read from the server, again when
 * read back) or its two photos (JPEG files). One file per exercise in a folder of the app, tied to
 * the server of the Réglages like the copy of the week. Only the exercises of the week are kept:
 * the files of the others are taken away at each keep, so the folder never grows.
 */

/** An exercise as the copy gives it back. */
interface KeptExercise {
  exercise: TrainingExercise;
  /** The drawings of the start and of the end; `null` when the entry has none, or not kept. */
  drawings: [string, string] | null;
  /** The addresses of the files of the two photos; `null` likewise. */
  photos: [string, string] | null;
}

export interface ExerciseCopyStore {
  /** The exercise kept for the server of the Réglages, `null` without it. */
  read(id: string): Promise<KeptExercise | null>;
  /**
   * Keeps the exercises `ids` (those of the week): each one not yet kept whole is read from the
   * server; the files of any other exercise are taken away. Never fails: an exercise that cannot
   * be read is left out, the others are kept.
   */
  keepWeek(ids: readonly string[]): Promise<void>;
}

export interface ExerciseCopyDeps {
  directory: () => Directory;
  /** The address of the server of the Réglages, `null` without Réglages. */
  server: () => string | null;
  client: Pick<ExercisesClient, 'getExercise' | 'getDrawing' | 'getPhoto'>;
}

/** The version of the files: a file of another version is not read. */
const VERSION = 1;

const fileSchema = z.object({
  version: z.literal(VERSION),
  server: z.string(),
  exercise: trainingExerciseSchema,
  drawings: z.tuple([z.string(), z.string()]).nullable(),
  photos: z.boolean(),
});

/** An id of the catalog, the only names the folder's files are built from. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The files of the copy: `<id>.json`, its temporary twin, and the photos `<id>-0.jpg`, `-1.jpg`. */
const OWN_FILE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.json(?:\.tmp)?|-[01]\.jpg)$/u;

/** The exercises of the catalog in the sessions of the week, each one once. */
export function exerciseIdsOf(active: TrainingActiveProgramResponse): string[] {
  const ids = active.sessions.flatMap((session) =>
    session.exercises.flatMap((exercise) =>
      exercise.exerciseId === null ? [] : [exercise.exerciseId],
    ),
  );
  return [...new Set(ids)];
}

/** Whether an entry shows photos rather than drawings (free-exercise-db). */
function hasPhotos(exercise: TrainingExercise): boolean {
  return exercise.images?.start.endsWith('.jpg') === true;
}

export function createExerciseCopy({
  directory,
  server,
  client,
}: ExerciseCopyDeps): ExerciseCopyStore {
  /** The keep under way, and the week asked meanwhile: kept once the one under way ends. */
  let running: Promise<void> | null = null;
  let asked: readonly string[] | null = null;

  function sheetFile(id: string): File {
    return new File(directory(), `${id}.json`);
  }

  function photoFile(id: string, position: 0 | 1): File {
    return new File(directory(), `${id}-${String(position)}.jpg`);
  }

  /** The exercise kept, read whole; `whole` says whether it lacks nothing of what it shows. */
  async function readKept(id: string): Promise<{ kept: KeptExercise; whole: boolean } | null> {
    try {
      const address = server();
      if (address === null || !ID.test(id)) return null;
      const target = sheetFile(id);
      // The move of a new sheet first takes the previous one away: its twin is read meanwhile.
      const file = target.exists ? target : new File(`${target.uri}.tmp`);
      if (!file.exists) return null;
      const parsed = fileSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success || parsed.data.server !== address) return null;
      const { exercise } = parsed.data;
      const [start, end] = parsed.data.drawings?.map(safeDrawing) ?? [];
      const drawings: [string, string] | null =
        start !== undefined && end !== undefined ? [start, end] : null;
      const files = [photoFile(id, 0), photoFile(id, 1)] as const;
      const photos: [string, string] | null =
        parsed.data.photos && files.every((one) => one.exists)
          ? [files[0].uri, files[1].uri]
          : null;
      const whole =
        exercise.images === null || (hasPhotos(exercise) ? photos !== null : drawings !== null);
      return { kept: { exercise, drawings, photos }, whole };
    } catch {
      return null;
    }
  }

  /** Reads an exercise from the server and keeps it; what fails is left out. */
  async function keepOne(id: string, address: string): Promise<void> {
    const exercise = await client.getExercise(id);
    let drawings: [string, string] | null = null;
    let photos = false;
    try {
      if (hasPhotos(exercise)) {
        const [start, end] = await Promise.all([client.getPhoto(id, 0), client.getPhoto(id, 1)]);
        await photoFile(id, 0).write(start);
        await photoFile(id, 1).write(end);
        photos = true;
      } else if (exercise.images !== null) {
        drawings = await Promise.all([client.getDrawing(id, 0), client.getDrawing(id, 1)]);
      }
    } catch {
      // The sheet is kept without its images: they are asked again at the next keep.
    }
    const content = { version: VERSION, server: address, exercise, drawings, photos };
    const target = sheetFile(id);
    const draft = new File(`${target.uri}.tmp`);
    await draft.write(JSON.stringify(content));
    await draft.move(target, { overwrite: true });
  }

  async function keep(ids: readonly string[]): Promise<void> {
    try {
      const address = server();
      if (address === null) return;
      const wanted = new Set(ids.filter((id) => ID.test(id)));
      const folder = directory();
      folder.create({ idempotent: true, intermediates: true });
      for (const entry of folder.list()) {
        const id = OWN_FILE.exec(entry.name)?.[1];
        if (entry instanceof File && id !== undefined && !wanted.has(id)) entry.delete();
      }
      for (const id of wanted) {
        if ((await readKept(id))?.whole === true) continue;
        try {
          await keepOne(id, address);
        } catch {
          // Out of reach or refused: this exercise waits for the next keep.
        }
      }
    } catch {
      // A folder that cannot be written: the copy stays as it was.
    }
  }

  /** Keeps the weeks asked, one keep at a time, the last week asked winning. */
  async function drain(ids: readonly string[]): Promise<void> {
    let next: readonly string[] | null = ids;
    while (next !== null) {
      asked = null;
      await keep(next);
      next = asked;
    }
    running = null;
  }

  return {
    // Never behind a keep: offline, its reads may each take their whole delay to fail.
    async read(id) {
      return (await readKept(id))?.kept ?? null;
    },
    keepWeek(ids) {
      if (running !== null) {
        asked = ids;
        return running;
      }
      running = drain(ids);
      return running;
    },
  };
}

/** The folder of the app's copy, in its documents (not the cache the system may clear). */
export function exerciseCopyDirectory(): Directory {
  return new Directory(Paths.document, 'training-exercises');
}

/** The app's copy of the sheets of the week, tied to the server of the Réglages. */
export const exerciseCopy = createExerciseCopy({
  directory: exerciseCopyDirectory,
  server: () => useSettingsStore.getState().settings?.serverUrl ?? null,
  client: exercisesApi,
});
