import { listNameKey, type TrainingPain, type TrainingProgram } from '@murphy/shared';
import type { TrainingProgramStore } from './training';
import type { TrainingPainStore } from './trainingPains';
import type { TrainingProfileStore } from './trainingProfile';

/** What « Créer le programme » writes: the profile, the zones of the pains, the program. */
export interface TrainingStartInput {
  profile: Parameters<TrainingProfileStore['putProfile']>[0];
  /** The zones the program works on: a pain not followed yet is added, by its zone. */
  painZones: readonly string[];
  program: Parameters<TrainingProgramStore['createProgram']>[0];
}

export interface TrainingStart {
  /**
   * Writes a new program at once: the profile created or replaced, a pain followed for each zone
   * that no active pain names yet (whatever its case or accents), then the program and its first
   * week, the one before archived. All of it, or nothing.
   */
  startProgram(input: TrainingStartInput): {
    program: TrainingProgram;
    createdPains: TrainingPain[];
  };
}

/**
 * The start of a program, over the three stores of the training, in one transaction of the base.
 * `afterErase` runs once it is committed when a profile was replaced: inside the transaction, the
 * stores' own could not take the text before out of the write-ahead log.
 */
export function createTrainingStart({
  profile,
  pains,
  programs,
  transaction,
  afterErase,
}: {
  profile: TrainingProfileStore;
  pains: TrainingPainStore;
  programs: TrainingProgramStore;
  transaction: <T>(fn: () => T) => T;
  afterErase: () => void;
}): TrainingStart {
  return {
    startProgram(input) {
      const written = transaction(() => {
        const replaced = profile.getProfile() !== undefined;
        profile.putProfile(input.profile);
        const followed = new Set(
          pains
            .listPains()
            .filter((pain) => pain.status === 'active')
            .map((pain) => listNameKey(pain.zone)),
        );
        const createdPains: TrainingPain[] = [];
        for (const zone of input.painZones) {
          const key = listNameKey(zone);
          if (followed.has(key)) continue;
          followed.add(key);
          createdPains.push(pains.createPain({ zone }));
        }
        const program = programs.createProgram(input.program);
        return { program, createdPains, replaced };
      });
      // The profile before left the base.
      if (written.replaced) afterErase();
      return { program: written.program, createdPains: written.createdPains };
    },
  };
}
