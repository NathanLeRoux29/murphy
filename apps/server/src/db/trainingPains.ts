import {
  MAX_TRAINING_PAINS,
  trainingPainCreateRequestSchema,
  trainingPainLogSchema,
  trainingPainSchema,
  trainingPainUpdateRequestSchema,
  type TrainingPain,
  type TrainingPainHistoryResponse,
  type TrainingPainLog,
} from '@murphy/shared';
import { asc, count, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { DrizzleDb } from './client';
import { trainingPainLogs, trainingPains } from './schema';
import { checked, iso, readable } from './trainingCommon';
import { INVALID_PAIN, PAIN_NOT_FOUND, PAINS_FULL, TrainingError } from './trainingError';

type PainRow = typeof trainingPains.$inferSelect;
type PainLogRow = typeof trainingPainLogs.$inferSelect;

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

export interface TrainingPainStore {
  /** The pains, the active ones first, then the resolved ones, each the oldest first. */
  listPains(): TrainingPain[];
  getPain(id: string): TrainingPain | undefined;
  /** A pain followed from now on; refused past `MAX_TRAINING_PAINS` active ones. */
  createPain(input: z.input<typeof trainingPainCreateRequestSchema>): TrainingPain;
  /** Changes a pain, closes it (`status: 'resolved'`) or opens it again, within the cap. */
  updatePain(id: string, change: z.input<typeof trainingPainUpdateRequestSchema>): TrainingPain;
  /** A pain and its readings, the oldest first; `undefined` for an unknown pain. */
  painHistory(id: string): TrainingPainHistoryResponse | undefined;
}

/**
 * The pains the training follows. `afterErase` runs once text has left the base (a pain
 * rewritten), outside any transaction: it takes the text out of the write-ahead log too.
 */
export function createTrainingPainStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): TrainingPainStore {
  function painRow(id: string): PainRow | undefined {
    return db.select().from(trainingPains).where(eq(trainingPains.id, id)).get();
  }

  /** The pains followed at once: the active ones. */
  function activeCount(): number {
    return (
      db
        .select({ total: count() })
        .from(trainingPains)
        .where(eq(trainingPains.status, 'active'))
        .get()?.total ?? 0
    );
  }

  return {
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
        if (activeCount() >= MAX_TRAINING_PAINS) throw new TrainingError('full', PAINS_FULL);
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
        // Opened again, a resolved pain counts again among those followed.
        if (
          row.status === 'resolved' &&
          change.status === 'active' &&
          activeCount() >= MAX_TRAINING_PAINS
        ) {
          throw new TrainingError('full', PAINS_FULL);
        }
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
