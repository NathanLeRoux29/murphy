import { and, eq } from 'drizzle-orm';
import { frenchDayTitle } from '../greetings/dates';
import type { DrizzleDb } from './client';
import { conversations, trainingSessionConversations, trainingWeekConversations } from './schema';

/** The week of a program a conversation « Entraînement · semaine N » belongs to. */
export interface TrainingWeek {
  programId: string;
  weekNumber: number;
}

export interface TrainingTurnStore {
  /**
   * The conversation of a week of a program, where the app launches its turns (#333): the one
   * already linked to it, or a new one titled « Entraînement · semaine N », in one transaction.
   * A conversation the owner deleted is gone from the link: the next call creates another one.
   */
  weekConversation(week: TrainingWeek): string;
  /** The week a conversation belongs to; `undefined` for any other conversation. */
  conversationWeek(conversationId: string): TrainingWeek | undefined;
  /**
   * The conversation of a session, where the app launches the turn after it (#449): the one
   * already linked to it, or a new one titled « Séance du jeudi 17 décembre » (its day when
   * created), in one transaction. A conversation the owner deleted is gone from the link: the next
   * call creates another one.
   */
  sessionConversation(session: { id: string; day: string }): string;
  /** The session a conversation belongs to; `undefined` for any other conversation. */
  conversationSession(conversationId: string): string | undefined;
}

/** The title of the conversation of a week: the owner may rename it, the link stays. */
function trainingWeekTitle(weekNumber: number): string {
  return `Entraînement · semaine ${String(weekNumber)}`;
}

/**
 * The title of the conversation of a session, set at its creation: its weekday and its month in
 * full, without the year. The owner may rename it, the link stays.
 */
export function trainingSessionTitle(day: string): string {
  return `Séance du ${frenchDayTitle(day)}`;
}

export function createTrainingTurnStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
): TrainingTurnStore {
  return {
    weekConversation({ programId, weekNumber }) {
      return db.transaction((tx) => {
        const linked = tx
          .select({ conversationId: trainingWeekConversations.conversationId })
          .from(trainingWeekConversations)
          .where(
            and(
              eq(trainingWeekConversations.programId, programId),
              eq(trainingWeekConversations.weekNumber, weekNumber),
            ),
          )
          .get();
        if (linked !== undefined) return linked.conversationId;
        const timestamp = now();
        const id = newId();
        tx.insert(conversations)
          .values({
            id,
            title: trainingWeekTitle(weekNumber),
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .run();
        tx.insert(trainingWeekConversations)
          .values({ programId, weekNumber, conversationId: id })
          .run();
        return id;
      });
    },
    conversationWeek(conversationId) {
      return db
        .select({
          programId: trainingWeekConversations.programId,
          weekNumber: trainingWeekConversations.weekNumber,
        })
        .from(trainingWeekConversations)
        .where(eq(trainingWeekConversations.conversationId, conversationId))
        .get();
    },
    sessionConversation({ id: sessionId, day }) {
      return db.transaction((tx) => {
        const linked = tx
          .select({ conversationId: trainingSessionConversations.conversationId })
          .from(trainingSessionConversations)
          .where(eq(trainingSessionConversations.sessionId, sessionId))
          .get();
        if (linked !== undefined) return linked.conversationId;
        const timestamp = now();
        const id = newId();
        tx.insert(conversations)
          .values({
            id,
            title: trainingSessionTitle(day),
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .run();
        tx.insert(trainingSessionConversations).values({ sessionId, conversationId: id }).run();
        return id;
      });
    },
    conversationSession(conversationId) {
      return db
        .select({ sessionId: trainingSessionConversations.sessionId })
        .from(trainingSessionConversations)
        .where(eq(trainingSessionConversations.conversationId, conversationId))
        .get()?.sessionId;
    },
  };
}
