import { mealWeekSchema, type MealWeek } from '@murphy/shared';
import { File, Paths } from 'expo-file-system';

import { createKeptCopy, type KeptCopyDeps } from '../offline/keptCopy';
import { useSettingsStore } from '../settings/store';

/**
 * The copy of the current week of meals kept on the phone (#600), on the model of the training's
 * (`training/weekCopy.ts`): replaced at each successful read of the current week, read when the
 * server is out of reach (the shop gets a poor signal). A JSON file in the app's folder
 * (`offline/keptCopy.ts`).
 */
interface MealWeekCopy {
  /** When it was kept: an instant, ISO 8601. */
  savedAt: string;
  week: MealWeek;
}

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

export type MealWeekCopyDeps = KeptCopyDeps;

/** The file of the app's copy, in its folder of documents (not the cache the system may clear). */
export function mealWeekCopyFile(): File {
  return new File(Paths.document, 'meals-week.json');
}

/** The copy of the week, in `file` (see `createKeptCopy`). */
export function createMealWeekCopy(deps: MealWeekCopyDeps): MealWeekCopyStore {
  const copy = createKeptCopy({ version: 1, field: 'week', schema: mealWeekSchema }, deps);
  return {
    async read() {
      const kept = await copy.read();
      return kept === null ? null : { savedAt: kept.savedAt, week: kept.value };
    },
    startRead: () => copy.startRead(),
    keepWeek: (started, week) => copy.keep(started, week),
  };
}

/** The app's copy of the week of meals, tied to the server of the Réglages. */
export const mealWeekCopy = createMealWeekCopy({
  file: mealWeekCopyFile,
  server: () => useSettingsStore.getState().settings?.serverUrl ?? null,
});
