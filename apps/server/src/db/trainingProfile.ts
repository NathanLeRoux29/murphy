import {
  trainingProfileRequestSchema,
  trainingProfileSchema,
  trainingProfileUpdateRequestSchema,
  type TrainingProfile,
  type TrainingProfileRequest,
} from '@murphy/shared';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { DrizzleDb } from './client';
import { readJson } from './json';
import { trainingProfile } from './schema';
import { checked, iso, readable } from './trainingCommon';
import { INVALID_PROFILE, PROFILE_NOT_FOUND, TrainingError } from './trainingError';

type ProfileRow = typeof trainingProfile.$inferSelect;

/** The single row of the profile. */
const PROFILE_ID = 1;

/** The profile as the app reads it, `undefined` when a column does not parse. */
function toProfile(row: ProfileRow): TrainingProfile | undefined {
  const parsed = trainingProfileSchema.safeParse({
    goal: row.goal,
    goalDay: row.goalDay,
    level: row.level,
    equipment: readJson(row.equipment),
    availability: readJson(row.availability),
    reviewWeekday: row.reviewWeekday,
    reviewTime: row.reviewTime,
    updatedAt: iso(row.updatedAt),
  });
  return parsed.success ? parsed.data : undefined;
}

export interface TrainingProfileStore {
  /** The profile, `undefined` before the owner gave one. */
  getProfile(): TrainingProfile | undefined;
  /** Creates or replaces the profile whole: no goal day, no equipment, Sunday 19:00 when not said. */
  putProfile(input: z.input<typeof trainingProfileRequestSchema>): TrainingProfile;
  /** Changes some fields of the profile, the others kept; refused when there is none. */
  updateProfile(change: z.input<typeof trainingProfileUpdateRequestSchema>): TrainingProfile;
}

/**
 * The training profile of the owner. `afterErase` runs once a profile was replaced, outside any
 * transaction: it takes the text before out of the write-ahead log too.
 */
export function createTrainingProfileStore(
  db: DrizzleDb,
  now: () => number,
  afterErase: () => void,
): TrainingProfileStore {
  function profileRow(): ProfileRow | undefined {
    return db.select().from(trainingProfile).where(eq(trainingProfile.id, PROFILE_ID)).get();
  }

  function writeProfile(profile: TrainingProfileRequest): TrainingProfile {
    const values = {
      goal: profile.goal,
      goalDay: profile.goalDay,
      level: profile.level,
      equipment: JSON.stringify(profile.equipment),
      availability: JSON.stringify(profile.availability),
      reviewWeekday: profile.reviewWeekday,
      reviewTime: profile.reviewTime,
      updatedAt: now(),
    };
    const written = db.transaction(() => {
      const replaced = profileRow() !== undefined;
      const row = db
        .insert(trainingProfile)
        .values({ id: PROFILE_ID, ...values })
        .onConflictDoUpdate({ target: trainingProfile.id, set: values })
        .returning()
        .get();
      return { row, replaced };
    });
    // The profile before left the base.
    if (written.replaced) afterErase();
    return readable(toProfile(written.row));
  }

  return {
    getProfile() {
      const row = profileRow();
      return row === undefined ? undefined : toProfile(row);
    },
    putProfile(input) {
      return writeProfile(checked(trainingProfileRequestSchema, input, INVALID_PROFILE));
    },
    updateProfile(input) {
      const change = checked(trainingProfileUpdateRequestSchema, input, INVALID_PROFILE);
      const row = profileRow();
      const current = row === undefined ? undefined : toProfile(row);
      if (current === undefined) throw new TrainingError('not_found', PROFILE_NOT_FOUND);
      // The schema of the request keeps the fields of a profile, its date of change left out.
      return writeProfile(
        checked(trainingProfileRequestSchema, { ...current, ...change }, INVALID_PROFILE),
      );
    },
  };
}
