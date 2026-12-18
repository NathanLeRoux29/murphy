import { eq } from 'drizzle-orm';
import { MONTHS, WEEKDAYS } from '../greetings/dates';
import type { DrizzleDb } from './client';
import { briefingConversations, conversations } from './schema';

export interface BriefingStore {
  /**
   * The conversation of a day (`YYYY-MM-DD`), where the app launches the morning briefing: the
   * one already linked to it, or a new one titled « Briefing du vendredi 18 décembre », in one
   * transaction. A conversation the owner deleted is gone from the link: the next call creates
   * another one.
   */
  dayConversation(day: string): string;
  /** The day a conversation is the briefing of; `undefined` for any other conversation. */
  conversationDay(conversationId: string): string | undefined;
}

/**
 * The title of the conversation of a day, set at its creation: its weekday and its month in full,
 * without the year (« Briefing du vendredi 18 décembre », « Briefing du vendredi 1er janvier »).
 * The owner may rename it, the link stays.
 */
export function briefingTitle(day: string): string {
  const at = new Date(Date.parse(`${day}T00:00:00Z`));
  const weekday = WEEKDAYS[(at.getUTCDay() + 6) % 7] ?? '';
  const month = MONTHS[at.getUTCMonth()] ?? '';
  const date = at.getUTCDate();
  return `Briefing du ${weekday} ${date === 1 ? '1er' : String(date)} ${month}`;
}

export function createBriefingStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
): BriefingStore {
  return {
    dayConversation(day) {
      return db.transaction((tx) => {
        const linked = tx
          .select({ conversationId: briefingConversations.conversationId })
          .from(briefingConversations)
          .where(eq(briefingConversations.day, day))
          .get();
        if (linked !== undefined) return linked.conversationId;
        const timestamp = now();
        const id = newId();
        tx.insert(conversations)
          .values({ id, title: briefingTitle(day), createdAt: timestamp, updatedAt: timestamp })
          .run();
        tx.insert(briefingConversations).values({ day, conversationId: id }).run();
        return id;
      });
    },
    conversationDay(conversationId) {
      return db
        .select({ day: briefingConversations.day })
        .from(briefingConversations)
        .where(eq(briefingConversations.conversationId, conversationId))
        .get()?.day;
    },
  };
}
