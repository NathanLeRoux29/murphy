import { GREETING_PERIODS, type Greeting } from '@murphy/shared';
import { eq, lt, sql } from 'drizzle-orm';
import { previousDay, utcDate } from '../greetings/dates';
import type { DrizzleDb } from './client';
import { greetings, settings } from './schema';

/** The settings key where the greetings keep their generation state. */
export const GREETINGS_STATE_KEY = 'greetings';

export interface GreetingStore {
  /** The greetings of a date, each period in order, its greetings in insertion order. */
  listForDate(date: string): Greeting[];
  /**
   * Records a whole batch for a date, in one transaction, replacing the batch the date held, and
   * erases the batches older than the two last days: only today and yesterday stay, and the days
   * ahead, which the phone may have asked for.
   */
  saveBatch(date: string, batch: readonly Greeting[]): void;
  /**
   * Erases every greeting and the generation state, in one transaction: the memory card lost a
   * fact or was cleared, and a greeting may come from the fact that is gone.
   */
  forgetAll(): void;
}

const PERIOD_INDEX = new Map(GREETING_PERIODS.map((period, index) => [period, index]));

export function createGreetingStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
): GreetingStore {
  const today = () => utcDate(now());
  return {
    listForDate(date: string): Greeting[] {
      // The `rowid` keeps the insertion order of the batch: the `id`, a UUID, would shuffle it.
      const rows = db
        .select({
          period: greetings.period,
          title: greetings.title,
          subtitle: greetings.subtitle,
          rowid: sql<number>`rowid`,
        })
        .from(greetings)
        .where(eq(greetings.date, date))
        .all();
      // In the period order, then in insertion order: the sort is stable.
      return rows
        .sort(
          (left, right) =>
            (PERIOD_INDEX.get(left.period) ?? 0) - (PERIOD_INDEX.get(right.period) ?? 0),
        )
        .map(({ period, title, subtitle }) => ({ period, title, subtitle }));
    },
    saveBatch(date: string, batch: readonly Greeting[]): void {
      db.transaction(() => {
        db.delete(greetings)
          .where(lt(greetings.date, previousDay(today())))
          .run();
        db.delete(greetings).where(eq(greetings.date, date)).run();
        const createdAt = now();
        for (const { period, title, subtitle } of batch) {
          db.insert(greetings)
            .values({ id: newId(), date, period, title, subtitle, createdAt })
            .run();
        }
      });
    },
    forgetAll(): void {
      db.transaction(() => {
        db.delete(greetings).run();
        db.delete(settings).where(eq(settings.key, GREETINGS_STATE_KEY)).run();
      });
    },
  };
}
