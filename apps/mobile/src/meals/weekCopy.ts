import { mealWeekSchema, type MealWeek } from '@murphy/shared';
import { File, Paths } from 'expo-file-system';
import { z } from 'zod';

import { useSettingsStore } from '../settings/store';

/**
 * The copy of the current week of meals kept on the phone (#600), on the model of the training's
 * (`training/weekCopy.ts`): replaced at each successful read of the current week, read when the
 * server is out of reach (the shop gets a poor signal). A JSON file in the app's folder.
 */
interface MealWeekCopy {
  /** When it was kept: an instant, ISO 8601. */
  savedAt: string;
  week: MealWeek;
}

/** The version of the file: a file of another version is not read. */
const VERSION = 1;

/**
 * The file as written, read by the shared schema: a damaged file is no copy at all. `server` is the
 * address of the Réglages (never the access code): a copy of another server is no copy.
 */
const fileSchema = z.object({
  version: z.literal(VERSION),
  server: z.string(),
  savedAt: z.iso.datetime(),
  week: mealWeekSchema,
});

export interface MealWeekCopyStore {
  /** The copy of the server of the Réglages; `null` without one, or when it cannot be read. */
  read(): Promise<MealWeekCopy | null>;
  /** Marks the start of a read of the server: what `keepWeek` is given with its answer. */
  startRead(): number;
  /**
   * Keeps `week`, read by the read `started`, in place of the copy — unless the copy in place came
   * from a read started later: the copy never goes back. Never fails.
   */
  keepWeek(started: number, week: MealWeek): Promise<void>;
}

export interface MealWeekCopyDeps {
  /** Where the copy lives; its temporary twin is next to it (`<name>.tmp`). */
  file: () => File;
  /** The address of the server of the Réglages, `null` without Réglages. */
  server: () => string | null;
  now?: () => Date;
}

/** The file of the app's copy, in its folder of documents (not the cache the system may clear). */
export function mealWeekCopyFile(): File {
  return new File(Paths.document, 'meals-week.json');
}

/**
 * The copy, in `file`: written whole to a temporary file first, then moved in its place, so that an
 * app killed while it writes leaves the previous copy, and the temporary file is read when the copy
 * is missing. The writes follow one another in their order.
 */
export function createMealWeekCopy({
  file,
  server,
  now = () => new Date(),
}: MealWeekCopyDeps): MealWeekCopyStore {
  let last: Promise<unknown> = Promise.resolve();
  let reads = 0;
  /** The start of the read the copy in place came from, in this run of the app. */
  let kept = 0;

  function temporary(target: File): File {
    return new File(`${target.uri}.tmp`);
  }

  async function readFile(target: File, address: string): Promise<MealWeekCopy | null> {
    try {
      if (!target.exists) return null;
      const parsed = fileSchema.safeParse(JSON.parse(await target.text()));
      if (!parsed.success || parsed.data.server !== address) return null;
      return { savedAt: parsed.data.savedAt, week: parsed.data.week };
    } catch {
      return null;
    }
  }

  async function read(): Promise<MealWeekCopy | null> {
    try {
      const address = server();
      if (address === null) return null;
      const target = file();
      const copy = await readFile(target, address);
      if (copy !== null || target.exists) return copy;
      return await readFile(temporary(target), address);
    } catch {
      return null;
    }
  }

  async function write(started: number, week: MealWeek): Promise<void> {
    if (started <= kept) return;
    try {
      const address = server();
      if (address === null) return;
      const content = { version: VERSION, server: address, savedAt: now().toISOString(), week };
      const target = file();
      const draft = temporary(target);
      await draft.write(JSON.stringify(content));
      await draft.move(target, { overwrite: true });
      kept = started;
    } catch {
      // Out of reach (a full disk, say): the copy stays as it was, the screen as it is.
    }
  }

  return {
    async read() {
      await last;
      return read();
    },
    startRead() {
      reads += 1;
      return reads;
    },
    keepWeek(started, week) {
      const next = last.then(() => write(started, week));
      last = next;
      return next;
    },
  };
}

/** The app's copy of the week of meals, tied to the server of the Réglages. */
export const mealWeekCopy = createMealWeekCopy({
  file: mealWeekCopyFile,
  server: () => useSettingsStore.getState().settings?.serverUrl ?? null,
});
