import {
  addDays,
  MEAL_HISTORY_DAYS,
  MEAL_LEFTOVERS_DAYS,
  shortenedLine,
  weekStart,
  type Meal,
  type MealSlot,
  type MealSlotLeftovers,
} from '@murphy/shared';

import { servingsLabel } from './recipes';
import { weekdayOf } from './training';

/*
 * The texts of the tab Semaine of the Cuisine page (#600), as the mockup writes them
 * (`docs/superpowers/specs/maquettes/2026-12-29-semaine-courses.html`, sections 1 and 2). The days
 * are `YYYY-MM-DD`, read part by part: never converted through a time zone. The texts of a slot
 * come from the owner or from a card: shown as plain text only.
 */

const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'] as const;
const WEEKDAYS_SHORT = ['Dim.', 'Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.'] as const;
const MONTHS = [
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
] as const;
const MONTHS_SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
] as const;

/** The meals as a sentence says them. */
const MEAL_WORDS: Readonly<Record<Meal, string>> = { lunch: 'midi', dinner: 'soir' };

/** The longest title the count of the tools menu shows, in code points. */
const TONIGHT_TITLE_LENGTH = 24;

function monthAndDate(day: string): { month: number; date: number } {
  const [, month = 1, date = 1] = day.split('-').map(Number);
  return { month, date };
}

/** « 1er » for the first of a month, the number otherwise. */
function ordinal(date: number): string {
  return date === 1 ? '1er' : String(date);
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** « 4 janv. », « 1er mars »: a day of a month, short, as the card of a week names its Monday. */
export function shortDayWords(day: string): string {
  const { month, date } = monthAndDate(day);
  return `${ordinal(date)} ${MONTHS_SHORT[month - 1] ?? ''}`;
}

/** The meal as a sentence says it: « midi », « soir ». */
export function mealWords(meal: Meal): string {
  return MEAL_WORDS[meal];
}

/** « mardi soir »: a slot, in a sentence. */
function slotWords(day: string, meal: Meal): string {
  return `${WEEKDAYS[weekdayOf(day)] ?? ''} ${MEAL_WORDS[meal]}`;
}

/** « mardi 29 », « vendredi 1er »: a day of the week, inside a sentence. */
function dayInSentence(day: string): string {
  return `${WEEKDAYS[weekdayOf(day)] ?? ''} ${ordinal(monthAndDate(day).date)}`;
}

/** « Mardi 29 »: a day of the week, as the sheet and screen readers say it. */
export function dayWords(day: string): string {
  return capitalized(dayInSentence(day));
}

/** The dates of a week: « 28 déc. – 3 janv. », « 4 – 10 janv. ». */
function weekDates(start: string): string {
  const first = monthAndDate(start);
  const last = monthAndDate(addDays(start, 6));
  const lastLabel = `${String(last.date)} ${MONTHS_SHORT[last.month - 1] ?? ''}`;
  if (first.month === last.month) return `${String(first.date)} – ${lastLabel}`;
  return `${String(first.date)} ${MONTHS_SHORT[first.month - 1] ?? ''} – ${lastLabel}`;
}

/**
 * The head of the week shown: « Cette semaine · 28 déc. – 3 janv. », « Semaine prochaine · … »,
 * « Semaine dernière · … », the dates alone further back. `current` is the Monday of this week.
 */
export function mealWeekLabel(start: string, current: string): string {
  const dates = weekDates(start);
  if (start === current) return `Cette semaine · ${dates}`;
  if (start === addDays(current, 7)) return `Semaine prochaine · ${dates}`;
  if (start === addDays(current, -7)) return `Semaine dernière · ${dates}`;
  return dates;
}

/** A day of the grid: « Mar. » and « 29 ». */
export function mealDayLabel(day: string): { weekday: string; date: string } {
  return { weekday: WEEKDAYS_SHORT[weekdayOf(day)] ?? '', date: String(monthAndDate(day).date) };
}

/** The title of the sheet of a slot: « Mardi 29 · soir », « Vendredi 1er · midi ». */
export function slotSheetTitle(day: string, meal: Meal): string {
  return `${dayWords(day)} · ${MEAL_WORDS[meal]}`;
}

/** What a slot holds, in a few words: the recipe, the text, « Restes : <titre> ». */
export function slotTitle(slot: MealSlot): string {
  if (slot.recipe !== null) return slot.recipe.title;
  if (slot.leftoversOf !== null) return `Restes : ${slot.leftoversOf.title}`;
  return slot.text ?? '';
}

/**
 * The servings a slot shows: for a recipe, those cooked (its own and those kept for leftovers);
 * for leftovers, theirs; none for a text.
 */
export function slotServings(slot: MealSlot): number | null {
  if (slot.recipe !== null) return slot.recipe.servings + slot.leftoverServings;
  return slot.leftoversOf?.servings ?? null;
}

/** A slot of the grid, for screen readers: « Mardi 29, soir : Curry de poulet, 4 parts ». */
export function mealSlotLabel(day: string, meal: Meal, slot: MealSlot | null): string {
  const where = `${dayWords(day)}, ${MEAL_WORDS[meal]}`;
  if (slot === null) return `${where} : rien de prévu`;
  const servings = slotServings(slot);
  return `${where} : ${slotTitle(slot)}${servings === null ? '' : `, ${servingsLabel(servings)}`}`;
}

/**
 * The count of the entry « Cuisine » of the tools menu (#600): « ce soir : <titre court> » when a
 * dinner is planned `today`, `null` otherwise (the count of recipes stays).
 */
export function tonightLabel(slots: readonly MealSlot[], today: string): string | null {
  const tonight = slots.find((slot) => slot.date === today && slot.meal === 'dinner');
  if (tonight === undefined) return null;
  const short = (title: string) => shortenedLine(title, TONIGHT_TITLE_LENGTH);
  if (tonight.leftoversOf !== null)
    return `ce soir : restes de ${short(tonight.leftoversOf.title)}`;
  return `ce soir : ${short(slotTitle(tonight))}`;
}

/** Whether a slot comes before another in the week. */
function before(a: Pick<MealSlot, 'date' | 'meal'>, b: Pick<MealSlot, 'date' | 'meal'>): boolean {
  return a.date === b.date ? a.meal === 'lunch' && b.meal === 'dinner' : a.date < b.date;
}

/**
 * The meals leftovers can come from for the slot `date`, `meal`: those of the 3 days before, and
 * the lunch for the dinner of the same day, never leftovers themselves (the server's rule); the
 * closest first.
 */
export function leftoversCandidates(
  slots: readonly MealSlot[],
  date: string,
  meal: Meal,
): MealSlot[] {
  const first = addDays(date, -MEAL_LEFTOVERS_DAYS);
  return slots
    .filter(
      (slot) => slot.leftoversOf === null && slot.date >= first && before(slot, { date, meal }),
    )
    .sort((a, b) => (before(a, b) ? 1 : -1));
}

/**
 * Under the choice of leftovers: their servings are added to the meal they come from, so nothing
 * more is bought — « Curry de poulet (mardi soir) passe de 2 à 4 parts ».
 */
export function leftoversHint(origin: MealSlot, servings: number): string {
  if (origin.recipe === null) return 'Rien de plus dans les courses.';
  const now = origin.recipe.servings + origin.leftoverServings;
  return `Rien de plus dans les courses : ${origin.recipe.title} (${slotWords(origin.date, origin.meal)}) passe de ${String(now)} à ${String(now + servings)} parts.`;
}

/**
 * On the sheet of a recipe that keeps servings for leftovers: « 2 parts serviront aux restes de
 * mercredi midi : tu cuisines 4 parts. ». The meals named are those of `slots` (the week shown);
 * leftovers in another week are only counted.
 */
export function leftoversNote(slot: MealSlot, slots: readonly MealSlot[]): string | null {
  if (slot.recipe === null || slot.leftoverServings === 0) return null;
  const count = slot.leftoverServings;
  const kept =
    count === 1 ? '1 part servira aux restes' : `${String(count)} parts serviront aux restes`;
  const where = slots
    .filter((one) => one.leftoversOf?.slotId === slot.id)
    .map((one) => slotWords(one.date, one.meal));
  const meals = where.length === 0 ? '' : ` de ${where.join(' et ')}`;
  return `${kept}${meals} : tu cuisines ${servingsLabel(slot.recipe.servings + count)}.`;
}

/**
 * The days of a week in a sentence, for the notification « Je te prépare la semaine ? »: « 4 au
 * 10 janvier », « 28 décembre au 3 janvier ».
 */
export function weekRangeWords(start: string): string {
  const first = monthAndDate(start);
  const last = monthAndDate(addDays(start, 6));
  const lastWords = `${ordinal(last.date)} ${MONTHS[last.month - 1] ?? ''}`;
  if (first.month === last.month) return `${ordinal(first.date)} au ${lastWords}`;
  return `${ordinal(first.date)} ${MONTHS[first.month - 1] ?? ''} au ${lastWords}`;
}

/** The request « Proposer » makes ready: « Prépare-moi la semaine du lundi 4 janvier. ». */
export function proposeWeekMessage(start: string): string {
  const { month, date } = monthAndDate(start);
  return `Prépare-moi la semaine du lundi ${ordinal(date)} ${MONTHS[month - 1] ?? ''}.`;
}

/** A meal leftovers can come from, in the sheet: « Curry de poulet · mardi soir ». */
export function leftoversChoiceLabel(origin: MealSlot): string {
  return `${slotTitle(origin)} · ${slotWords(origin.date, origin.meal)}`;
}

/**
 * The confirmation before a slot with leftovers is emptied or replaced: « Ses restes de mercredi
 * midi partiront aussi. ». The meals named are those of `slots` (the week shown).
 */
export function leftoversGoneLabel(slot: MealSlot, slots: readonly MealSlot[]): string {
  const where = slots
    .filter((one) => one.leftoversOf?.slotId === slot.id)
    .map((one) => slotWords(one.date, one.meal));
  return where.length === 0
    ? 'Ses restes partiront aussi.'
    : `Ses restes de ${where.join(' et ')} partiront aussi.`;
}

/** Whether a slot has leftovers planned: servings kept for them, or a slot of the week taking them. */
export function hasLeftovers(slot: MealSlot, slots: readonly MealSlot[]): boolean {
  return slot.leftoverServings > 0 || slots.some((one) => one.leftoversOf?.slotId === slot.id);
}

/** Where the leftovers of a slot come from: « Restes de Curry de poulet · mardi soir ». */
export function leftoversOfLabel(origin: MealSlotLeftovers): string {
  return `Restes de ${origin.title} · ${slotWords(origin.date, origin.meal)}`;
}

/**
 * The oldest week the tab shows (#600): the first one the server lets change whole, its Monday no
 * further back than `MEAL_HISTORY_DAYS` before `today` (older slots are erased).
 */
export function firstMealWeek(today: string): string {
  const oldest = addDays(today, -MEAL_HISTORY_DAYS);
  const monday = weekStart(oldest);
  return monday === oldest ? monday : addDays(monday, 7);
}

/**
 * The head of the screen « Faire les courses » (#601): the recipe meals counted and the days they
 * are taken from, `from` to the end of the week of `start` — « 5 repas, du mardi 29 au dimanche 3 ».
 */
export function shoppingHeadLabel(meals: number, from: string, start: string): string {
  const end = addDays(start, 6);
  const days =
    from >= end ? dayInSentence(end) : `du ${dayInSentence(from)} au ${dayInSentence(end)}`;
  return `${String(meals)} repas, ${days}`;
}
