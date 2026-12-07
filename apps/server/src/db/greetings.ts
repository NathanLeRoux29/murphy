import { GREETING_PERIODS, type Greeting } from '@murphy/shared';
import { eq, lt, sql } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { greetings } from './schema';

export interface GreetingStore {
  /** The greetings of a date, each period in order, its greetings in insertion order. */
  listForDate(date: string): Greeting[];
  /**
   * Records a whole batch for a date, in one transaction, replacing the batch the date held, and
   * erases the batches older than the two last days: only today and yesterday stay, and the days
   * ahead, which the phone may have asked for.
   */
  saveBatch(date: string, batch: readonly Greeting[]): void;
}

/** The UTC date of a timestamp, `AAAA-MM-JJ`. */
export function utcDate(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

/** The UTC date of the day before `date`. */
function previousDay(date: string): string {
  return utcDate(Date.parse(`${date}T00:00:00Z`) - 24 * 60 * 60 * 1000);
}

const PERIOD_INDEX = new Map(GREETING_PERIODS.map((period, index) => [period, index]));

export function createGreetingStore(db: DrizzleDb, now: () => number, newId: () => string) {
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
  };
}
