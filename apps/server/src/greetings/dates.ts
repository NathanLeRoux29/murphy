/** The dates of the greetings: their shape, their distance to today, their French wording. */

/** The UTC date of a timestamp, `AAAA-MM-JJ`. */
export function utcDate(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The UTC date of the day before `date`. */
export function previousDay(date: string): string {
  return utcDate(Date.parse(`${date}T00:00:00Z`) - DAY_MS);
}

/** A `AAAA-MM-JJ` date that exists: February keeps its 29th only in leap years. */
function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed) && utcDate(parsed) === value;
}

/** The refusals of a date of the phone, its shape or its distance: greetings and briefing. */
export const DATE_FORMAT_MESSAGE = 'La date doit être un jour au format AAAA-MM-JJ.';
export const DATE_TOO_FAR_MESSAGE = "La date ne doit pas être à plus d'un jour d'aujourd'hui.";

/** Why a date asked of `GET /greetings` is refused: its shape, or a day too far from today. */
export type GreetingDateProblem = 'format' | 'too_far';

/**
 * `undefined` when the route may serve the date: a real `AAAA-MM-JJ` day, at one day from the
 * server's today at most, so that the phone, whose own day may start earlier or later, is served.
 */
export function greetingDateProblem(
  value: unknown,
  today: string,
): GreetingDateProblem | undefined {
  if (typeof value !== 'string' || !isCalendarDate(value)) return 'format';
  const asked = Date.parse(`${value}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  return Math.abs(asked - now) > DAY_MS ? 'too_far' : undefined;
}

/** The days of the week in French, Monday first: the greetings and the briefing share them. */
export const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
/** The months in French, January first: the greetings and the card of the agenda share them. */
export const MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];

/** The date as the model reads it: « lundi 7 décembre 2026 ». */
export function formatFrenchDate(date: string): string {
  const at = new Date(Date.parse(`${date}T00:00:00Z`));
  const weekday = WEEKDAYS[(at.getUTCDay() + 6) % 7] ?? '';
  const month = MONTHS[at.getUTCMonth()] ?? '';
  return `${weekday} ${String(at.getUTCDate())} ${month} ${String(at.getUTCFullYear())}`;
}

/**
 * The day as a title names it: its weekday and its month in full, without the year (« vendredi
 * 18 décembre », « vendredi 1er janvier »).
 */
export function frenchDayTitle(date: string): string {
  const at = new Date(Date.parse(`${date}T00:00:00Z`));
  const weekday = WEEKDAYS[(at.getUTCDay() + 6) % 7] ?? '';
  const month = MONTHS[at.getUTCMonth()] ?? '';
  const day = at.getUTCDate();
  return `${weekday} ${day === 1 ? '1er' : String(day)} ${month}`;
}

/** The seasons as the calendar of the owner turns them, the 1st of the month: « hiver »… */
export function seasonOf(date: string): 'hiver' | 'printemps' | 'été' | 'automne' {
  const month = new Date(Date.parse(`${date}T00:00:00Z`)).getUTCMonth() + 1;
  if (month >= 3 && month <= 5) return 'printemps';
  if (month >= 6 && month <= 8) return 'été';
  if (month >= 9 && month <= 11) return 'automne';
  return 'hiver';
}
