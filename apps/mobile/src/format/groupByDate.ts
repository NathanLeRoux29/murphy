/** The date groups of the side menu, in their order on screen. */
export type DateGroupKey = 'today' | 'yesterday' | 'older';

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

/**
 * A calendar day, as the instant of its midnight in UTC: two days compare as numbers, and the day
 * before is counted on the calendar, not in hours, so a day of 23 or 25 hours (change of time)
 * makes no difference.
 */
type CalendarDay = number;

/** The calendar day of `instant` as `format` sees it, in its time zone; `offset` days later. */
function calendarDay(format: Intl.DateTimeFormat, instant: Date, offset = 0): CalendarDay {
  let year = 0;
  let month = 0;
  let day = 0;
  for (const { type, value } of format.formatToParts(instant)) {
    if (type === 'year') year = Number(value);
    else if (type === 'month') month = Number(value);
    else if (type === 'day') day = Number(value);
  }
  return Date.UTC(year, month - 1, day + offset);
}

/**
 * Groups items by the calendar day of their last update (`updatedAt`) in `timeZone` (the phone's
 * when not given): « Aujourd'hui », « Hier », then « Plus ancien ». Empty groups are left out. A
 * date after today (the phone's clock behind the server's) counts as today.
 */
export function groupByDate<T extends { updatedAt: string }>(
  items: readonly T[],
  now: Date,
  timeZone?: string,
): DateGroup<T>[] {
  const format = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    ...(timeZone === undefined ? {} : { timeZone }),
  });
  const today = calendarDay(format, now);
  const yesterday = calendarDay(format, now, -1);
  const groups: Record<DateGroupKey, T[]> = { today: [], yesterday: [], older: [] };
  for (const item of items) {
    const day = calendarDay(format, new Date(item.updatedAt));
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
