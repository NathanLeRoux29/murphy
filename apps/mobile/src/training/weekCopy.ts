import {
  trainingActiveProgramResponseSchema,
  trainingProfileResponseSchema,
  type TrainingActiveProgramResponse,
  type TrainingProfile,
} from '@murphy/shared';
import { File, Paths } from 'expo-file-system';
import { z } from 'zod';

import { useSettingsStore } from '../settings/store';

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

/**
 * The file as written: read by the shared schemas, so a damaged file is no copy at all. `server`
 * is the address of the Réglages (never the access code): a copy of another server is no copy.
 */
const fileSchema = z.object({
  version: z.literal(VERSION),
  server: z.string(),
  savedAt: z.iso.datetime(),
  active: trainingActiveProgramResponseSchema,
  profile: trainingProfileResponseSchema.shape.profile,
});

export interface WeekCopyStore {
  /**
   * The copy of the server of the Réglages; `null` without one, without Réglages, for a copy of
   * another server, or when the file cannot be read as a whole.
   */
  read(): Promise<WeekCopy | null>;
  /** Marks the start of a read of the server: what `keepWeek` is given with its answer. */
  startRead(): number;
  /**
   * Keeps `active`, read by the read `started`, in place of the copy — unless the copy in place
   * came from a read started later (a slow read of the page ending after that of a session):
   * the copy never goes back. `profile` left out (a read without it, or whose profile failed),
   * the copy keeps the one it had. Never fails: a file that cannot be written leaves the copy as
   * it was.
   */
  keepWeek(
    started: number,
    active: TrainingActiveProgramResponse,
    profile?: TrainingProfile | null,
  ): Promise<void>;
}

export interface WeekCopyDeps {
  /** Where the copy lives; its temporary twin is next to it (`<name>.tmp`). */
  file: () => File;
  /** The address of the server of the Réglages, `null` without Réglages. */
  server: () => string | null;
  now?: () => Date;
}

/** The file of the app's copy, in its folder of documents (not the cache the system may clear). */
export function weekCopyFile(): File {
  return new File(Paths.document, 'training-week.json');
}

/**
 * The copy, in `file`. Written whole to a temporary file first, then moved in its place: an app
 * killed while it writes leaves the previous copy. The move first takes the previous copy away
 * (`expo-file-system`), so the temporary file is read when the copy is missing. The writes follow
 * one another in their order.
 */
export function createWeekCopy({
  file,
  server,
  now = () => new Date(),
}: WeekCopyDeps): WeekCopyStore {
  let last: Promise<unknown> = Promise.resolve();
  let reads = 0;
  /** The start of the read the copy in place came from, in this run of the app. */
  let kept = 0;

  function temporary(target: File): File {
    return new File(`${target.uri}.tmp`);
  }

  async function readFile(target: File, address: string): Promise<WeekCopy | null> {
    try {
      if (!target.exists) return null;
      const parsed = fileSchema.safeParse(JSON.parse(await target.text()));
      if (!parsed.success || parsed.data.server !== address) return null;
      const { savedAt, active, profile } = parsed.data;
      return { savedAt, active, profile };
    } catch {
      return null;
    }
  }

  async function read(): Promise<WeekCopy | null> {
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

  async function write(
    started: number,
    active: TrainingActiveProgramResponse,
    profile: TrainingProfile | null | undefined,
  ): Promise<void> {
    if (started <= kept) return;
    try {
      const address = server();
      if (address === null) return;
      const previous = profile === undefined ? ((await read())?.profile ?? null) : profile;
      const content = {
        version: VERSION,
        server: address,
        savedAt: now().toISOString(),
        active,
        profile: previous,
      };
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
    keepWeek(started, active, profile) {
      const next = last.then(() => write(started, active, profile));
      last = next;
      return next;
    },
  };
}

/** The app's copy of the week, tied to the server of the Réglages. */
export const weekCopy = createWeekCopy({
  file: weekCopyFile,
  server: () => useSettingsStore.getState().settings?.serverUrl ?? null,
});
