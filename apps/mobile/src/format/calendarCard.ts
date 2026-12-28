import {
  calendarRepeatSchema,
  MAX_REPEAT_COUNT,
  type Action,
  type ActionArgs,
  type CalendarCard,
  type CalendarCardEvent,
  type CalendarRepeat,
} from '@murphy/shared';

import type { ActionContent, FoldedLine } from './actionCard';
import { countedLength } from './textLength';

/**
 * What the cards of the calendar write to the owner's Google Agenda read, in French written by
 * hand (mockup of 2026-12-05, parts 2 to 5 and 7): the dates and the hours of the stamps the
 * server gives, in the zone the server says they hold — never the phone's own —, the words of
 * each state, and the form the panel « Modifier » edits. No `Intl`: Hermes does not carry it.
 */

/** The longest title of an event, as the server's writing tools allow. */
export const MAX_EVENT_TITLE_LENGTH = 120;

const WEEKDAYS_SHORT = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'] as const;
const WEEKDAYS_LONG = [
  'dimanche',
  'lundi',
  'mardi',
  'mercredi',
  'jeudi',
  'vendredi',
  'samedi',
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
const MONTHS_LONG = [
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

/** The parts of a day a stamp holds: `2026-12-08` and `2026-12-08T14:30` alike. */
function dayOf(stamp: string): { weekday: number; day: number; monthIndex: number } {
  const instant = Date.parse(`${stamp.slice(0, 10)}T12:00:00Z`);
  const day = new Date(instant).getUTCDay();
  return {
    weekday: day,
    day: Number(stamp.slice(8, 10)),
    monthIndex: Number(stamp.slice(5, 7)) - 1,
  };
}

/** The date for the eye: « mar. 8 déc. ». */
export function frenchDateShort(stamp: string): string {
  const { weekday, day, monthIndex } = dayOf(stamp);
  return `${WEEKDAYS_SHORT[weekday] ?? ''} ${String(day)} ${MONTHS_SHORT[monthIndex] ?? ''}`;
}

/** The date for screen readers: « mardi 8 décembre ». */
export function frenchDateLong(stamp: string): string {
  const { weekday, day, monthIndex } = dayOf(stamp);
  return `${WEEKDAYS_LONG[weekday] ?? ''} ${String(day)} ${MONTHS_LONG[monthIndex] ?? ''}`;
}

/** The hour of a timed stamp, as the mockup writes it: « 14 h 30 », « 9 h ». */
export function frenchTime(stamp: string): string {
  const hour = Number(stamp.slice(11, 13));
  const minutes = stamp.slice(14, 16);
  return `${String(hour)} h${minutes === '00' ? '' : ` ${minutes}`}`;
}

/** The hours of an event, told short: « 14 h 30–15 h 30 ». */
function frenchRange(event: { start: string; end: string }): string {
  return `${frenchTime(event.start)}–${frenchTime(event.end)}`;
}

/** The parts of a slot the two spellings share. */
interface Slot {
  start: string;
  end: string;
  allDay: boolean;
}

/** The day carried by a number of days: its date alone moves, the rest stands. */
function shiftDay(day: string, days: number): string {
  if (days === 0) return day;
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The day after a day, `YYYY-MM-DD`. */
function nextDay(day: string): string {
  return shiftDay(day, 1);
}

/**
 * Whether a timed event ends at the very midnight that follows its start (23 h → 0 h): it reads
 * as one evening, on the start's day alone. A slot that starts at midnight too is a whole day
 * long (0 h → 0 h the next day): it reads as the span of days it is, never as « 0 h–0 h ».
 */
function endsAtNextMidnight(event: Slot): boolean {
  return (
    nextDay(event.start.slice(0, 10)) === event.end.slice(0, 10) &&
    event.end.slice(11, 16) === '00:00' &&
    event.start.slice(11, 16) !== '00:00'
  );
}

/** The slot for the eye: « mar. 8 déc. · 14 h 30–15 h 30 », « mar. 8 déc. · toute la journée ». */
export function slotShort(event: Slot): string {
  if (event.allDay) {
    return event.start === event.end
      ? `${frenchDateShort(event.start)} · toute la journée`
      : `du ${frenchDateShort(event.start)} au ${frenchDateShort(event.end)} · toute la journée`;
  }
  if (event.start.slice(0, 10) === event.end.slice(0, 10) || endsAtNextMidnight(event)) {
    return `${frenchDateShort(event.start)} · ${frenchRange(event)}`;
  }
  return `du ${frenchDateShort(event.start)} ${frenchTime(event.start)} au ${frenchDateShort(event.end)} ${frenchTime(event.end)}`;
}

/** The slot for screen readers: « mardi 8 décembre, de 14 h 30 à 15 h 30 ». */
export function slotLong(event: Slot): string {
  const day = frenchDateLong(event.start);
  if (event.allDay) {
    return event.start === event.end
      ? `${day}, toute la journée`
      : `du ${frenchDateLong(event.start)} au ${frenchDateLong(event.end)}, toute la journée`;
  }
  if (event.start.slice(0, 10) === event.end.slice(0, 10) || endsAtNextMidnight(event)) {
    return `${day}, de ${frenchTime(event.start)} à ${frenchTime(event.end)}`;
  }
  return `du ${frenchDateLong(event.start)} ${frenchTime(event.start)} au ${frenchDateLong(event.end)} ${frenchTime(event.end)}`;
}

/**
 * What the card says of the events the period crosses, written out, never color alone. For an
 * event that repeats, the overlap may fall on another occurrence: its day is said too.
 */
export function overlapsLine(
  overlaps: NonNullable<CalendarCard['overlaps']>,
  withDay = false,
): string {
  const first = overlaps.items[0];
  if (first === undefined) return '';
  const rest = overlaps.count - 1;
  const day = withDay ? `${frenchDateShort(first.start)} ` : '';
  return `Chevauche : ${first.title} ${day}${frenchRange(first)}${
    rest === 1 ? ' et 1 autre' : rest > 1 ? ` et ${String(rest)} autres` : ''
  }`;
}

/**
 * What the card says of the calendars whose overlaps could not be read (a quota, a refusal of
 * Google): three named at most, the others counted, never taken for free — the words of the
 * server's own detail.
 */
export function uncheckedLine({
  count,
  names,
}: NonNullable<CalendarCard['uncheckedCalendars']>): string {
  const rest = count - names.length;
  const list =
    rest > 0
      ? `les agendas ${names.join(', ')} et ${String(rest)} ${rest === 1 ? 'autre' : 'autres'}`
      : names.length === 1
        ? `l’agenda ${names[0] ?? ''}`
        : `les agendas ${names.slice(0, -1).join(', ')} et ${names.at(-1) ?? ''}`;
  return `Chevauchements non vérifiés dans ${list}.`;
}

/** The card of the agenda an action writes with, `null` for any other action. */
export function calendarCard(action: Action): CalendarCard | null {
  return action.proposal.calendar ?? null;
}

/** The words of each operation, as the mockup writes them. */
const OPERATIONS = {
  create: {
    heading: 'Nouvel événement',
    confirmLabel: 'Créer',
    runningText: 'Création dans Google Agenda…',
    doneLead: 'Créé',
    doneAnnouncement: 'Événement créé',
    cancelledLead: 'Annulé',
    cancelledText: 'Tu as annulé. Rien n’a été ajouté à ton agenda.',
  },
  update: {
    heading: 'Modifier un événement',
    confirmLabel: 'Appliquer',
    runningText: 'Modification dans Google Agenda…',
    doneLead: 'Modifié',
    doneAnnouncement: 'Événement modifié',
    cancelledLead: 'Annulé',
    cancelledText: 'Tu as annulé. L’événement n’a pas bougé.',
  },
  delete: {
    heading: 'Supprimer un événement',
    confirmLabel: 'Supprimer',
    runningText: 'Suppression dans Google Agenda…',
    doneLead: 'Supprimé',
    doneAnnouncement: 'Événement supprimé',
    cancelledLead: 'Suppression annulée',
    cancelledText: 'Tu as annulé. L’événement est toujours dans ton agenda.',
  },
} as const;

/** Why a carried-out write failed, as the mockup writes each one, said once to screen readers. */
const FAILURES = {
  outage: {
    text: 'Google Agenda ne répond pas. Ta proposition est gardée.',
    announcement: 'Google Agenda ne répond pas, ta proposition est gardée',
  },
  disconnected: {
    // Réglages › Google says how, from the app or from the PC (#570).
    text: 'Murphy n’a plus accès à ton agenda Google. Reconnecte Google dans Réglages › Google, puis réessaie.',
    announcement:
      'Murphy n’a plus accès à ton agenda Google, reconnecte Google dans Réglages › Google',
  },
  changed: {
    text: 'L’événement a changé depuis la proposition.',
    announcement: 'L’événement a changé depuis la proposition',
  },
  gone: {
    text: 'Cet événement n’est plus dans ton agenda.',
    announcement: 'Cet événement n’est plus dans ton agenda',
  },
} as const;

/** What a failure without any known reason says, as any other card does. */
const GENERIC_FAILURE = {
  text: 'Le résultat n’est pas confirmé. Ta proposition est gardée.',
  announcement: 'Le résultat n’est pas confirmé, réessaie.',
} as const;

/** What the card of a modification cut short after the cut adds, on the flag the server sends. */
const HALF_DONE_NOTE =
  'La série est déjà coupée dans Google Agenda : réessaie pour créer la suite, sinon les ' +
  'prochaines occurrences manqueront.';

/** What the card says once « Revoir » reread the service: it waits again, on what Google holds. */
export const REVIEW_NOTE = 'Revue avec la version actuelle de Google Agenda.';

/** The event the action acts on: the one after the action, the one it was, for a deletion. */
function shownEvent(card: CalendarCard): CalendarCardEvent {
  return card.event;
}

/** What the folded line carries after its lead, for the eye: « Garagiste, mar. 8 déc. · 14 h 30–15 h 30 ». */
function lineTitle(card: CalendarCard): string {
  const title = shownEvent(card).title ?? '(sans titre)';
  return `${title}, ${slotShort(shownEvent(card))}`;
}

/**
 * The long slot screen readers say, with the repetition of a creation that repeats: « à partir
 * du jeudi 15 janvier, de 18 h à 21 h 30 · Chaque semaine, le jeudi · sans fin » — a slot over
 * several days already starts with « du », never doubled.
 */
function saidSlot(card: CalendarCard, slot: string): string {
  if (card.operation !== 'create' || card.recurrence === undefined) return slot;
  return `à partir ${slot.startsWith('du ') ? '' : 'du '}${slot} · ${card.recurrence}`;
}

/** What screen readers say of a folded line, after its lead: the long slot. */
function lineLabel(card: CalendarCard, lead: string): string {
  const title = shownEvent(card).title ?? '(sans titre)';
  return `${lead} : ${title}, ${saidSlot(card, slotLong(shownEvent(card)))}. Ouvrir le détail`;
}

/**
 * The content of a card of the calendar, chosen by its operation and its state: the same states
 * as any card, the words of the mockup, and a folded line once decided (a `gone` failure folds
 * too: the event is no longer there, the card keeps its detail).
 */
export function calendarContent(action: Action, card: CalendarCard): ActionContent {
  const words = OPERATIONS[card.operation];
  const event = shownEvent(card);
  const before = card.before;
  const title = event.title ?? '(sans titre)';
  const moves =
    card.operation === 'update' &&
    (before?.start !== undefined || before?.end !== undefined || before?.allDay !== undefined);
  const span = moves
    ? `de ${slotLong({
        start: before.start ?? event.start,
        end: before.end ?? event.end,
        allDay: before.allDay ?? event.allDay,
      })} à ${slotLong(event)}`
    : slotLong(event);
  const headerLabel = `${words.heading} : ${title}, ${saidSlot(card, span)}`;
  const doneLine: FoldedLine = {
    mark: 'done',
    lead: words.doneLead,
    label: lineLabel(card, words.doneLead),
  };
  const cancelledLine: FoldedLine = {
    mark: 'cancelled',
    lead: words.cancelledLead,
    label: lineLabel(card, words.cancelledLead),
  };
  const goneLine: FoldedLine = {
    mark: 'cancelled',
    lead: FAILURES.gone.announcement,
    label: lineLabel(card, FAILURES.gone.announcement),
  };
  // A write of the agenda is never refused for good (`refused` is Gmail's): read as any other.
  const failure =
    action.failure === undefined || action.failure === 'refused'
      ? undefined
      : FAILURES[action.failure];
  const gone = action.state === 'failed' && action.failure === 'gone';
  const line =
    action.state === 'done'
      ? doneLine
      : action.state === 'cancelled'
        ? cancelledLine
        : gone
          ? goneLine
          : null;
  const announcement =
    action.state === 'done'
      ? words.doneAnnouncement
      : action.state === 'cancelled'
        ? words.cancelledLead
        : gone
          ? FAILURES.gone.announcement
          : action.state === 'failed'
            ? (failure ?? GENERIC_FAILURE).announcement
            : null;
  return {
    heading: words.heading,
    headerLabel,
    labels: [],
    notice: action.halfDone === true && card.operation === 'update' ? HALF_DONE_NOTE : null,
    confirmLabel: words.confirmLabel,
    runningText: words.runningText,
    failedText:
      action.failure === undefined ? GENERIC_FAILURE.text : (failure ?? GENERIC_FAILURE).text,
    failedAnnouncement:
      action.failure === undefined
        ? GENERIC_FAILURE.announcement
        : (failure ?? GENERIC_FAILURE).announcement,
    linkLabel: 'Voir dans Google Agenda',
    cancelledText: words.cancelledText,
    line,
    lineTitle: lineTitle(card),
    announcement,
    /** The panel edits a creation or a change, on the calendars the card says are writable. */
    editable: card.operation !== 'delete' && card.writableCalendars !== undefined,
    /** The title is struck out once the event is gone from the agenda: deleted, gone, cancelled. */
    lineStruck: calendarStruck(action, card),
    /** A grey line, no green mark of success: a failed action that folded. */
    lineGrey: gone,
  };
}

/**
 * Whether the title of the card reads struck out: the event is no longer in the agenda, because
 * it was deleted, or because it is gone. A cancelled deletion leaves the title standing.
 */
export function calendarStruck(action: Action, card: CalendarCard): boolean {
  return (
    (action.state === 'failed' && action.failure === 'gone') ||
    (action.state === 'cancelled' && card.operation !== 'delete') ||
    (action.state === 'done' && card.operation === 'delete')
  );
}

/** What the detail of a decided card says of the write: « Créé dans Perso », « Modifié ». */
export function doneText(card: CalendarCard): string {
  if (card.operation === 'delete') return 'Supprimé';
  if (card.operation === 'update') return 'Modifié';
  return `Créé dans ${card.event.calendar.name}`;
}

/** The form the panel « Modifier » edits, from the event as the action leaves it. */
export interface CalendarForm {
  title: string;
  /** The day the event starts on, `YYYY-MM-DD`. */
  date: string;
  /** The day it ends on: the same for most events, another one for a span of days. */
  endDate: string;
  allDay: boolean;
  /** The hours of a timed event, `HH:MM`; empty on an all-day one, until the switch turns off. */
  start: string;
  end: string;
  location: string;
  description: string;
  /** The reference of the calendar the event goes to. */
  calendar: string;
}

const DEFAULT_TIMES = { start: '09:00', end: '10:00' } as const;

/** The hours a stamp holds: none on an all-day one, the defaults then. */
function timeOf(stamp: string): string {
  return stamp.length >= 16 ? stamp.slice(11, 16) : '';
}

/** The form of a creation or a change; `null` for a deletion, or without where to write. */
export function calendarForm(card: CalendarCard): CalendarForm | null {
  if (card.operation === 'delete' || card.writableCalendars === undefined) return null;
  const { event } = card;
  const times = event.allDay
    ? { ...DEFAULT_TIMES }
    : {
        start: timeOf(event.start) || DEFAULT_TIMES.start,
        end: timeOf(event.end) || DEFAULT_TIMES.end,
      };
  return {
    title: event.title ?? '',
    date: event.start.slice(0, 10),
    endDate: event.end.slice(0, 10),
    allDay: event.allDay,
    ...times,
    location: event.location ?? '',
    description: event.description ?? '',
    calendar: event.calendar.ref,
  };
}

/**
 * What blocks « Enregistrer »: an empty or too long title, or an end that does not follow the
 * start.
 */
export type CalendarProblem = 'title' | 'titleLength' | 'end';

/**
 * The end day of the form once its start day moves to `date`: the end moves by the same number
 * of days — the length of the event is kept, as Google Agenda keeps it — for as long as the user
 * has not set the end day themselves in the panel (`touched`): it then stays where they put it.
 */
export function endDateAfterMove(
  form: { date: string; endDate: string },
  date: string,
  touched: boolean,
): string {
  if (touched || date === form.date) return form.endDate;
  const days = Math.round(
    (Date.parse(`${date}T12:00:00Z`) - Date.parse(`${form.date}T12:00:00Z`)) / 86_400_000,
  );
  return shiftDay(form.endDate, days);
}

/**
 * The arguments « Enregistrer » sends: the form, trimmed, over the arguments of the action (its
 * part kept, its portée with them); whether they change anything from the form read `before`,
 * whether the server may take them, and what blocks them. A creation names the calendar it goes
 * to (`calendar`), a change the one it moves to (`moveTo`); a place or a description left empty
 * is sent empty, which the server takes for a removal on a change and ignores on a creation. The
 * end keeps its own day: an all-day event over several days and an event that ends after midnight
 * hold both, the panel shows the end day then. The end day is the one the form carries: the
 * panel keeps it in step with the start day as the user edits (`endDateAfterMove`), so the sent
 * end is always the end the fields showed.
 */
export function calendarEdit(
  card: CalendarCard,
  args: ActionArgs,
  before: CalendarForm,
  form: CalendarForm,
): { args: ActionArgs; changed: boolean; valid: boolean; problem: CalendarProblem | null } {
  const title = form.title.trim();
  const endDate = form.endDate;
  const start = form.allDay ? form.date : `${form.date}T${form.start}`;
  const end = form.allDay ? endDate : `${endDate}T${form.end}`;
  const location = form.location.trim();
  const description = form.description.trim();
  const problem: CalendarProblem | null =
    title === ''
      ? 'title'
      : countedLength(title) > MAX_EVENT_TITLE_LENGTH
        ? 'titleLength'
        : form.allDay
          ? endDate < form.date
            ? 'end'
            : null
          : end <= start
            ? 'end'
            : null;
  const edit =
    card.operation === 'update' ? { moveTo: form.calendar } : { calendar: form.calendar };
  const next: ActionArgs = {
    ...args,
    title,
    start,
    end,
    allDay: form.allDay,
    location,
    description,
    ...edit,
  };
  const changed =
    before.title.trim() !== title ||
    before.date !== form.date ||
    before.endDate !== form.endDate ||
    before.allDay !== form.allDay ||
    before.start !== form.start ||
    before.end !== form.end ||
    before.location.trim() !== location ||
    before.description.trim() !== description ||
    before.calendar !== form.calendar;
  return { args: next, changed, valid: problem === null, problem };
}

/** The frequencies the panel offers, « Aucune » first. */
export type RepeatFrequency = 'none' | CalendarRepeat['frequency'];

/** How the repetition ends: never, at a day, after a number of times. */
export type RepeatEnd = 'never' | 'until' | 'count';

/**
 * The réglage « Répétition » of the panel, on a creation alone (issue #313, mockup of the
 * 2026-12-10, part 2): the frequency, the days of a weekly one (`0` is Sunday), every how many,
 * and the end. The day and the number of an end not chosen stay ready, should the owner pick it.
 */
export interface RepeatForm {
  frequency: RepeatFrequency;
  weekdays: number[];
  interval: number;
  end: RepeatEnd;
  /** The last day, `YYYY-MM-DD`, included. */
  until: string;
  /** The number of times, as typed. */
  count: string;
}

/** What blocks « Enregistrer » in the réglage « Répétition ». */
export type RepeatProblem = 'weekdays' | 'startDay' | 'until' | 'count';

/** How far the end at a day stands by default, from the start: about a month. */
const DEFAULT_UNTIL_DAYS = 30;

/** The number of times offered by default. */
const DEFAULT_COUNT = '10';

/** The day of the week of a day, `0` for Sunday. */
function weekdayOfDay(day: string): number {
  return new Date(Date.parse(`${day}T12:00:00Z`)).getUTCDay();
}

/** The settings of the arguments, the nulls a model sends read as absent; `null` when unreadable. */
function repeatOfArgs(args: ActionArgs): CalendarRepeat | null {
  const given = args['repeat'];
  if (typeof given !== 'object' || given === null || Array.isArray(given)) return null;
  const parsed = calendarRepeatSchema.safeParse(
    Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null)),
  );
  return parsed.success ? parsed.data : null;
}

/** The réglage of a creation, from its arguments; `null` for a change, a deletion, or nowhere to write. */
export function repeatForm(card: CalendarCard, args: ActionArgs): RepeatForm | null {
  if (card.operation !== 'create' || card.writableCalendars === undefined) return null;
  const date = card.event.start.slice(0, 10);
  const repeat = repeatOfArgs(args);
  return {
    frequency: repeat?.frequency ?? 'none',
    weekdays: repeat?.weekdays ?? [weekdayOfDay(date)],
    interval: repeat?.interval ?? 1,
    end: repeat?.until !== undefined ? 'until' : repeat?.count !== undefined ? 'count' : 'never',
    until: repeat?.until ?? shiftDay(date, DEFAULT_UNTIL_DAYS),
    count: repeat?.count === undefined ? DEFAULT_COUNT : String(repeat.count),
  };
}

/** The days of the week from Monday on, each once. */
function mondayFirst(weekdays: readonly number[]): number[] {
  return [...new Set(weekdays)].sort((left, right) => ((left + 6) % 7) - ((right + 6) % 7));
}

/** The settings a réglage stands for, and what blocks them, on an event starting on `date`. */
function settingsOf(
  form: RepeatForm,
  date: string,
): { repeat: ActionArgs | null; problem: RepeatProblem | null } {
  if (form.frequency === 'none') return { repeat: null, problem: null };
  const weekdays = mondayFirst(form.weekdays);
  const count = Number(form.count.trim());
  const problem: RepeatProblem | null =
    form.frequency === 'weekly' && weekdays.length === 0
      ? 'weekdays'
      : form.frequency === 'weekly' && !weekdays.includes(weekdayOfDay(date))
        ? 'startDay'
        : form.end === 'until' && form.until < date
          ? 'until'
          : form.end === 'count' &&
              (!/^\d+$/.test(form.count.trim()) || count < 1 || count > MAX_REPEAT_COUNT)
            ? 'count'
            : null;
  return {
    repeat: {
      frequency: form.frequency,
      ...(form.interval > 1 ? { interval: form.interval } : {}),
      ...(form.frequency === 'weekly' ? { weekdays } : {}),
      ...(form.end === 'until' ? { until: form.until } : {}),
      ...(form.end === 'count' ? { count } : {}),
    },
    problem,
  };
}

/**
 * What the réglage adds to the arguments « Enregistrer » sends: the settings, never a rule — the
 * server writes it; `null` to take a repetition away, nothing (`undefined`) for an event that
 * never repeated and still does not. Whether it changed from the réglage read `before`, and what
 * blocks it. The settings are those of `calendarRepeatSchema`, as the arguments carry them.
 */
export function repeatEdit(
  form: RepeatForm,
  before: RepeatForm,
  date: string,
): { repeat: ActionArgs | null | undefined; changed: boolean; problem: RepeatProblem | null } {
  const now = settingsOf(form, date);
  const then = settingsOf(before, date);
  const changed = JSON.stringify(now.repeat) !== JSON.stringify(then.repeat);
  return {
    repeat: now.repeat === null && !changed ? undefined : now.repeat,
    changed,
    problem: now.problem,
  };
}

/**
 * The réglage once the start moves from `from` to `to`: the day of the week of a weekly event
 * on one day follows it — several days are the owner's choice, they stay —, and an end at a day
 * that would fall before the new start moves after it.
 */
export function repeatAfterMove(form: RepeatForm, from: string, to: string): RepeatForm {
  const lone = form.weekdays.length === 1 && form.weekdays[0] === weekdayOfDay(from);
  const until = form.until < to ? shiftDay(to, DEFAULT_UNTIL_DAYS) : form.until;
  if (!lone && until === form.until) return form;
  return { ...form, ...(lone ? { weekdays: [weekdayOfDay(to)] } : {}), until };
}
