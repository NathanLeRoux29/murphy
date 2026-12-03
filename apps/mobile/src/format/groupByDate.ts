/** The date groups of the side menu, in their order on screen. */
type DateGroupKey = 'today' | 'yesterday' | 'older';

export interface DateGroup<T> {
  key: DateGroupKey;
  /** The heading shown above the group. */
  title: string;
  /** In the order of the list given. */
  items: T[];
}

const GROUP_ORDER: readonly DateGroupKey[] = ['today', 'yesterday', 'older'];

const TITLES: Readonly<Record<DateGroupKey, string>> = Object.freeze({
  today: "Aujourd'hui",
  yesterday: 'Hier',
  older: 'Plus ancien',
});

/** A date on the calendar, as `Date` gives it: `monthIndex` from 0 (January) to 11. */
export interface CalendarDate {
  year: number;
  monthIndex: number;
  day: number;
}

/** The calendar date of an instant, in some time zone. */
export type CalendarDayOf = (instant: Date) => CalendarDate;

/** The calendar date of an instant in the phone's time zone (local time). */
export const phoneCalendarDay: CalendarDayOf = (instant) => ({
  year: instant.getFullYear(),
  monthIndex: instant.getMonth(),
  day: instant.getDate(),
});

/**
 * A calendar day, as the instant of its midnight in UTC, `offset` days later: two days compare as
 * numbers, and the day before is counted on the calendar, not in hours, so a day of 23 or 25 hours
 * (change of time) makes no difference.
 */
function dayNumber({ year, monthIndex, day }: CalendarDate, offset = 0): number {
  return Date.UTC(year, monthIndex, day + offset);
}

/**
 * Groups items by the calendar day of their last update (`updatedAt`), in the phone's time zone
 * (`dayOf`, given by the tests for other time zones): « Aujourd'hui », « Hier », then « Plus
 * ancien ». Empty groups are left out. A date after today (the phone's clock behind the server's)
 * counts as today.
 */
export function groupByDate<T extends { updatedAt: string }>(
  items: readonly T[],
  now: Date,
  dayOf: CalendarDayOf = phoneCalendarDay,
): DateGroup<T>[] {
  const nowDate = dayOf(now);
  const today = dayNumber(nowDate);
  const yesterday = dayNumber(nowDate, -1);
  const groups: Record<DateGroupKey, T[]> = { today: [], yesterday: [], older: [] };
  for (const item of items) {
    const day = dayNumber(dayOf(new Date(item.updatedAt)));
    if (day >= today) groups.today.push(item);
    else if (day === yesterday) groups.yesterday.push(item);
    else groups.older.push(item);
  }
  return GROUP_ORDER.filter((key) => groups[key].length > 0).map((key) => ({
    key,
    title: TITLES[key],
    items: groups[key],
  }));
}
