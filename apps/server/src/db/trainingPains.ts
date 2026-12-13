import {
  MAX_TRAINING_PAINS,
  trainingPainCreateRequestSchema,
  trainingPainLogSchema,
  trainingPainSchema,
  trainingPainUpdateRequestSchema,
  trainingProfileRequestSchema,
  trainingProfileSchema,
  trainingProfileUpdateRequestSchema,
  type TrainingPain,
  type TrainingPainHistoryResponse,
  type TrainingPainLog,
  type TrainingProfile,
  type TrainingProfileRequest,
} from '@murphy/shared';
import { asc, count, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { DrizzleDb } from './client';
import { readJson } from './json';
import { trainingPainLogs, trainingPains, trainingProfile } from './schema';
import {
  INVALID_PAIN,
  INVALID_PROFILE,
  PAIN_NOT_FOUND,
  PAINS_FULL,
  PROFILE_NOT_FOUND,
  TrainingError,
} from './trainingError';

type ProfileRow = typeof trainingProfile.$inferSelect;
type PainRow = typeof trainingPains.$inferSelect;
type PainLogRow = typeof trainingPainLogs.$inferSelect;

/** The single row of the profile. */
const PROFILE_ID = 1;

const iso = (instant: number) => new Date(instant).toISOString();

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

/** The pain as the app reads it, `undefined` when a column does not parse. */
function toPain(row: PainRow): TrainingPain | undefined {
  const parsed = trainingPainSchema.safeParse({
    id: row.id,
    zone: row.zone,
    description: row.description,
    since: row.since,
    trigger: row.wakesUp,
    status: row.status,
    createdAt: iso(row.createdAt),
  });
  return parsed.success ? parsed.data : undefined;
}

/** A reading of a pain as the app reads it, `undefined` when a column does not parse. */
export function toPainLog(row: PainLogRow): TrainingPainLog | undefined {
  const parsed = trainingPainLogSchema.safeParse({
    id: row.id,
    painId: row.painId,
    at: iso(row.at),
    moment: row.moment,
    value: row.moment === 'next_morning' ? row.trend : row.intensity,
    sessionId: row.sessionId,
  });
  return parsed.success ? parsed.data : undefined;
}

/** A row this code has just written is always readable: if not, it is a bug of its own. */
function readable<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Donnée d'entraînement illisible.");
  return value;
}

/** The value `schema` makes of `input`, or the refusal `message`. */
export function checked<S extends z.ZodType>(
  schema: S,
  input: unknown,
  message: string,
): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new TrainingError('invalid', message);
  return parsed.data;
}

export interface TrainingProfileStore {
  /** The profile, `undefined` before the owner gave one. */
  getProfile(): TrainingProfile | undefined;
  /** Creates or replaces the profile whole: no goal day, no equipment, Sunday 19:00 when not said. */
  putProfile(input: z.input<typeof trainingProfileRequestSchema>): TrainingProfile;
  /** Changes some fields of the profile, the others kept; refused when there is none. */
  updateProfile(change: z.input<typeof trainingProfileUpdateRequestSchema>): TrainingProfile;
  /** The pains, the active ones first, then the resolved ones, each the oldest first. */
  listPains(): TrainingPain[];
  getPain(id: string): TrainingPain | undefined;
  /** A pain followed from now on; refused past `MAX_TRAINING_PAINS`, resolved ones included. */
  createPain(input: z.input<typeof trainingPainCreateRequestSchema>): TrainingPain;
  /** Changes a pain, or closes it (`status: 'resolved'`). */
  updatePain(id: string, change: z.input<typeof trainingPainUpdateRequestSchema>): TrainingPain;
  /** A pain and its readings, the oldest first; `undefined` for an unknown pain. */
  painHistory(id: string): TrainingPainHistoryResponse | undefined;
}

/**
 * The profile and the pains of the training. `afterErase` runs once text has left the base (a
 * profile replaced, a pain rewritten), outside any transaction: it takes the text out of the
 * write-ahead log too.
 */
export function createTrainingProfileStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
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

  function painRow(id: string): PainRow | undefined {
    return db.select().from(trainingPains).where(eq(trainingPains.id, id)).get();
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
    listPains() {
      return db
        .select()
        .from(trainingPains)
        .orderBy(
          sql`${trainingPains.status} = 'resolved'`,
          asc(trainingPains.createdAt),
          sql`rowid`,
        )
        .all()
        .map(toPain)
        .filter((pain) => pain !== undefined);
    },
    getPain(id) {
      const row = painRow(id);
      return row === undefined ? undefined : toPain(row);
    },
    createPain(input) {
      const pain = checked(trainingPainCreateRequestSchema, input, INVALID_PAIN);
      return db.transaction(() => {
        const total = db.select({ total: count() }).from(trainingPains).get()?.total ?? 0;
        if (total >= MAX_TRAINING_PAINS) throw new TrainingError('full', PAINS_FULL);
        const timestamp = now();
        const row = db
          .insert(trainingPains)
          .values({
            id: newId(),
            zone: pain.zone,
            description: pain.description,
            since: pain.since,
            wakesUp: pain.trigger,
            status: 'active',
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning()
          .get();
        return readable(toPain(row));
      });
    },
    updatePain(id, input) {
      const change = checked(trainingPainUpdateRequestSchema, input, INVALID_PAIN);
      const written = db.transaction(() => {
        const row = painRow(id);
        if (row === undefined) throw new TrainingError('not_found', PAIN_NOT_FOUND);
        const next = {
          zone: change.zone ?? row.zone,
          description: change.description === undefined ? row.description : change.description,
          since: change.since === undefined ? row.since : change.since,
          wakesUp: change.trigger === undefined ? row.wakesUp : change.trigger,
          status: change.status ?? row.status,
        };
        const rewritten =
          next.zone !== row.zone ||
          next.description !== row.description ||
          next.since !== row.since ||
          next.wakesUp !== row.wakesUp;
        const updated = db
          .update(trainingPains)
          .set({ ...next, updatedAt: now() })
          .where(eq(trainingPains.id, id))
          .returning()
          .get();
        return { row: updated, rewritten };
      });
      // The text before left the base.
      if (written.rewritten) afterErase();
      return readable(toPain(written.row));
    },
    painHistory(id) {
      const row = painRow(id);
      const pain = row === undefined ? undefined : toPain(row);
      if (pain === undefined) return undefined;
      const logs = db
        .select()
        .from(trainingPainLogs)
        .where(eq(trainingPainLogs.painId, id))
        .orderBy(asc(trainingPainLogs.at), sql`rowid`)
        .all()
        .map(toPainLog)
        .filter((log) => log !== undefined);
      return { pain, logs };
    },
  };
}
