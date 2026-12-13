import { eq } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { trainingCardWrites } from './schema';

export interface TrainingCardStore {
  /** Whether the write of the card of this action is done. */
  cardWritten(actionId: string): boolean;
  /** Notes the write of the card of this action done: in the transaction of the write. */
  markCardWritten(actionId: string): void;
}

/**
 * The marks of the cards of the training written: the idempotence key of their actions, the
 * action's id, kept beside what they wrote (`trainingCardWrites`).
 */
export function createTrainingCardStore(db: DrizzleDb, now: () => number): TrainingCardStore {
  return {
    cardWritten(actionId) {
      return (
        db
          .select({ actionId: trainingCardWrites.actionId })
          .from(trainingCardWrites)
          .where(eq(trainingCardWrites.actionId, actionId))
          .get() !== undefined
      );
    },
    markCardWritten(actionId) {
      db.insert(trainingCardWrites).values({ actionId, createdAt: now() }).run();
    },
  };
}
