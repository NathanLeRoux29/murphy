import {
  trainingActiveProgramResponseSchema,
  trainingProfileResponseSchema,
  type TrainingActiveProgramResponse,
  type TrainingProfile,
} from '@murphy/shared';
import { File, Paths } from 'expo-file-system';
import { z } from 'zod';

/**
 * The copy of the current week kept on the phone (#463, part A): the answer of the tab Semaine
 * (the active program and its current week, each session in detail with its sets done) and the
 * profile it shows. Replaced at each successful read; read when the server is out of reach. A
 * JSON file in the app's folder, never the encrypted storage of the settings (limited in size).
 */
export interface WeekCopy {
  /** When it was kept: an instant, ISO 8601. */
  savedAt: string;
  active: TrainingActiveProgramResponse;
  profile: TrainingProfile | null;
}

/** The version of the file: a file of another version is not read. */
const VERSION = 1;

/** The file as written: read by the shared schemas, so a damaged file is no copy at all. */
const fileSchema = z.object({
  version: z.literal(VERSION),
  savedAt: z.iso.datetime(),
  active: trainingActiveProgramResponseSchema,
  profile: trainingProfileResponseSchema.shape.profile,
});

export interface WeekCopyStore {
  /** The copy; `null` without one, or when the file cannot be read as a whole. */
  read(): Promise<WeekCopy | null>;
  /**
   * Keeps `active` in place of the copy, now. `profile` left out (a read without it, or whose
   * profile failed), the copy keeps the one it had. Never fails: a file that cannot be written
   * leaves the copy as it was.
   */
  keepWeek(active: TrainingActiveProgramResponse, profile?: TrainingProfile | null): Promise<void>;
}

/** The file of the app's copy, in its folder of documents (not the cache the system may clear). */
export function weekCopyFile(): File {
  return new File(Paths.document, 'training-week.json');
}

/**
 * The copy, in `file`. The writes follow one another in their order: a copy kept after another
 * one is the one left.
 */
export function createWeekCopy(
  file: () => File,
  now: () => Date = () => new Date(),
): WeekCopyStore {
  let last: Promise<unknown> = Promise.resolve();

  async function read(): Promise<WeekCopy | null> {
    try {
      const target = file();
      if (!target.exists) return null;
      const parsed = fileSchema.safeParse(JSON.parse(await target.text()));
      if (!parsed.success) return null;
      const { savedAt, active, profile } = parsed.data;
      return { savedAt, active, profile };
    } catch {
      return null;
    }
  }

  async function write(
    active: TrainingActiveProgramResponse,
    profile: TrainingProfile | null | undefined,
  ): Promise<void> {
    try {
      const kept = profile === undefined ? ((await read())?.profile ?? null) : profile;
      const content = { version: VERSION, savedAt: now().toISOString(), active, profile: kept };
      await file().write(JSON.stringify(content));
    } catch {
      // Out of reach (a full disk, say): the copy stays as it was, the screen as it is.
    }
  }

  return {
    async read() {
      await last;
      return read();
    },
    keepWeek(active, profile) {
      const next = last.then(() => write(active, profile));
      last = next;
      return next;
    },
  };
}

/** The app's copy of the week. */
export const weekCopy = createWeekCopy(weekCopyFile);
