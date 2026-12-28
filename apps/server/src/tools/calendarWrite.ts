import {
  calendarRefSchema,
  calendarRepeatSchema,
  isVisibleText,
  type CalendarCard,
  type CalendarCardBefore,
  type CalendarCardEvent,
} from '@murphy/shared';
import type { JSONValue } from 'ai';
import { z } from 'zod';

import {
  MAX_EVENT_DESCRIPTION_LENGTH,
  MAX_EVENT_DAYS,
  MAX_EVENT_LOCATION_LENGTH,
  MAX_EVENT_TITLE_LENGTH,
  byId,
  byRef,
  cardCalendarOf,
  dayAfter,
  dayBefore,
  daySpan,
  defaultWritableOf,
  eventIdForAction,
  frenchDay,
  frenchTime,
  frenchWeekday,
  instantOfEvent,
  instantOfStamp,
  overlapsLine,
  overlapsOfSlots,
  proposalOverlaps,
  uncheckedLine,
  uncheckedOf,
  withProposalOverlaps,
  type SlotsOverlaps,
  type UncheckedCalendars,
  periodOf,
  recurrenceText,
  resultLink,
  snapshotOf,
  stampOf,
  writableCalendarsOf,
  proposalUnavailableOf,
  writeFailureOf,
  type CalendarSnapshot,
  type SnapshotEntry,
} from './calendarCard.js';
import { calendarRefs } from './calendarEvents.js';
import {
  firstOccurrences,
  repeatProblem,
  repeatRule,
  repeatText,
  type RepeatProblem,
} from './calendarRepeat.js';
import { absentIfBlank } from './blankArgument.js';
import { shortened } from '../text.js';
import { GoogleError } from '../google/http.js';
import type { CalendarEvent, WritableCalendarClient } from '../google/calendar.js';
import { ProposalRefusal, ProposalUnavailable } from './proposeAction.js';
import { systemTimers } from '../timers.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';

/** The tool's names, as the model calls them. */
export const CALENDAR_CREATE_TOOL_NAME = 'calendar_create_event';
export const CALENDAR_UPDATE_TOOL_NAME = 'calendar_update_event';
export const CALENDAR_DELETE_TOOL_NAME = 'calendar_delete_event';

/** The key the server arguments of the three tools live under: the model never sends it. */
const SERVER_ARGS_KEY = 'google';

/** How long a local stamp reads: a day (`2026-12-08`), or a day and a minute (`2026-12-08T14:30`). */
const STAMP = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

/** How an identifier of an event reads: letters, digits, dash and underscore, 1024 at most. */
const EVENT_ID = /^[A-Za-z0-9_-]{1,1024}$/;

/** How long a run of a confirmed write may take, all requests to Google together. */
const CALENDAR_EXECUTION_TIMEOUT_MS = 25_000;

// For the model, fixed: what it may propose, and what it may not.
const UNKNOWN_CALENDAR =
  'Not proposed: that calendar is unknown or Murphy may not write to it. Read the calendars ' +
  'with calendar_events, and name one it lists as writable, by its reference (cal-…).';
const UNKNOWN_CALENDAR_FOR_OWNER = 'Cet agenda est inconnu, ou Murphy ne peut pas y écrire.';
const EVENT_NOT_FOUND =
  'Not proposed: no event of that identifier sits in that calendar. Read the day again with ' +
  'calendar_events, and name the event by the identifier it gave.';
const EVENT_NOT_FOUND_FOR_OWNER = "Cet événement n'est plus dans ton agenda.";
const INVITATION =
  'Not proposed: the event is an invitation the owner received, organized by someone else. ' +
  'Invitations are neither changed nor deleted in this step. Tell the owner.';
const INVITATION_FOR_OWNER = "C'est une invitation reçue : Murphy ne la modifie ni ne la supprime.";
const FROZEN_ARGUMENTS =
  'Not proposed: the event or the calendar of the card changed since it was built. The card ' +
  'acts on the event it was built for. Rebuild the card with the same calendar and event.';
const FROZEN_ARGUMENTS_FOR_OWNER =
  'La carte ne peut pas viser un autre événement : annule-la et redemande-la.';
const UNREADABLE_EVENT =
  'Not proposed: the event could not be read. Tell the owner, and propose it again later.';
const UNREADABLE_EVENT_FOR_OWNER = "L'événement n'a pas pu être relu. Réessaie dans un instant.";
const INSTANCE_MOVE =
  'Not proposed: one occurrence of an event that repeats cannot move to another calendar. ' +
  'Propose to change its hours instead, or to move the whole events another way.';
const INSTANCE_MOVE_FOR_OWNER =
  "Une occurrence d'un événement qui se répète ne peut pas changer d'agenda.";
const SCOPE_NEEDS_AN_INSTANCE =
  'Not proposed: the choice of scope needs one occurrence of an event that repeats. Read the ' +
  'day with calendar_events, and name one occurrence of it (its instances are what it lists). ' +
  'For « following », the identifier of the occurrence is what says where the rest starts.';
const SCOPE_NEEDS_AN_INSTANCE_FOR_OWNER =
  "Le choix de portée demande une occurrence d'un événement qui se répète.";
const INCOHERENT_PERIOD =
  'Not proposed: the end must come after the start, on at most 31 days, and an all-day event ' +
  'takes days alone (start and end as YYYY-MM-DD, the end included). A timed event takes ' +
  'YYYY-MM-DDTHH:MM for both. An hour may not exist, when the clocks change: pick another one.';
const INCOHERENT_PERIOD_FOR_OWNER =
  'Les heures ne vont pas ensemble : la fin doit venir après le début, sur 31 jours au plus.';
const CHANGED_ELSEWHERE = 'The event changed elsewhere since it was proposed.';
const CHANGED_AFTER_CHANGE =
  'Not applied: the move was refused because the event changed elsewhere after the change went ' +
  'through. The change is in place; ask the owner what to do with it.';
const GONE = 'The event is no longer in the calendar.';
const NO_ACTION = 'Not carried out: no action to carry out.';
const TIMEOUT = 'Google Calendar did not answer in time: the event may not be written.';
const CANCELLED_EVENT =
  'Not proposed: the event is cancelled. Read the day again with calendar_events, and name an ' +
  'event that is not.';
const CANCELLED_EVENT_FOR_OWNER = 'Cet événement est annulé.';
const TOO_MANY_OCCURRENCES =
  'Not proposed: the series brings more occurrences than this step reads (730). Tell the ' +
  'owner, and propose to act on the series another way.';
const TOO_MANY_OCCURRENCES_FOR_OWNER =
  'La série apporte plus de 730 occurrences : Murphy ne peut pas la couper.';
const UNREADABLE_LAST =
  'Not proposed: the last occurrence of the series could not be read. Tell the owner, and ' +
  'propose it again later.';
const UNREADABLE_LAST_FOR_OWNER =
  "La dernière occurrence de la série n'a pas pu être relue. Réessaie dans un instant.";
const ANOTHER_DAY =
  'Not proposed: this step does not yet know how to move the whole series to another day, its ' +
  'rule being what it is. The owner may change this occurrence alone, or do it in Google ' +
  'Calendar.';
const ANOTHER_DAY_FOR_OWNER =
  'Je ne sais pas encore déplacer à un autre jour toutes les occurrences de cette série. Tu ' +
  'peux modifier seulement celle-ci, ou le faire dans Google Agenda.';
const ALL_DAY_SWITCH =
  'Not proposed: changing a whole series to an all-day one, or the reverse, is beyond this ' +
  'step. The owner may do it in Google Calendar.';
const ALL_DAY_SWITCH_FOR_OWNER =
  'Pour passer toute la série en journée entière ou l’inverse, modifie-la dans Google Agenda.';
/** What a repetition that does not go together says, to the model and to the owner. */
const REPEAT_PROBLEMS: Record<RepeatProblem, { forModel: string; forOwner: string }> = {
  weekdays: {
    forModel: 'weekdays go with a weekly repetition only.',
    forOwner: 'les jours de la semaine ne vont qu’avec « Chaque semaine ».',
  },
  untilAndCount: {
    forModel: 'it ends at a day (until) or after a number of times (count), never both.',
    forOwner: 'elle finit à une date ou après un nombre de fois, pas les deux.',
  },
  untilBeforeStart: {
    forModel: 'its end (until) comes before the start of the event.',
    forOwner: 'sa fin tombe avant le début de l’événement.',
  },
  startDay: {
    forModel:
      'the day of the start is none of its weekdays: start the event on one of them, or add ' +
      'the day of the start to them.',
    forOwner: 'le premier jour de l’événement doit être l’un des jours choisis.',
  },
  longerThanGap: {
    forModel: 'the event lasts longer than the time between two occurrences.',
    forOwner: 'l’événement dure plus longtemps que l’écart entre deux répétitions.',
  },
};

/** How many occurrences of a new event that repeats the overlaps are looked for on. */
const REPEAT_OVERLAP_OCCURRENCES = 4;

/** Every null a model sends inside the settings of a repetition, read as absent. */
function withoutNulls(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== null));
}

const UNREADABLE_CUT =
  'Not carried out: the occurrence the action acts on could not be read back. The series may ' +
  'have been shortened already; check the agenda before asking again.';

/** A stamp the model sends: a day, or a day and a minute, in the zone the tools follow. */
const stampSchema = z.string().regex(STAMP);

/** The title of an event, as the model names it: 1 to 120 characters, all visible. */
const titleSchema = z
  .string()
  .trim()
  .refine((title) => {
    const points = Array.from(title).length;
    return points >= 1 && points <= MAX_EVENT_TITLE_LENGTH && isVisibleText(title);
  });

/** The title a change may bring: empty to clear it on purpose, or 1 to 120 visible characters. */
const changeableTitleSchema = z
  .string()
  .trim()
  .refine((title) => {
    const points = Array.from(title).length;
    return points >= 1 && points <= MAX_EVENT_TITLE_LENGTH && isVisibleText(title);
  }, 'The title must hold at least one visible character, without hidden ones.');

/**
 * A place or a description the model gives: bounded; a blank reads as absent. The optionality
 * stands inside, so that the blank the preprocess makes absent passes it: wrapped the other way
 * (`z.preprocess(…).optional()`), a blank would reach the string schema as an absent value and be
 * refused, which no edit of a creation without any place could survive.
 */
const boundedSchema = (max: number) =>
  z.preprocess(absentIfBlank, z.string().trim().max(max).optional());

/** The same, for a change: empty means cleared, on purpose. */
const changeableBoundedSchema = (max: number) => z.string().trim().max(max);

/** The snapshot entry as the arguments hold it, its Google id kept from the model; the app reads the references alone (`hideArgKeys`). */
const snapshotEntrySchema = z.object({
  ref: calendarRefSchema,
  id: z.string().min(1),
  name: z.string().min(1),
  color: z.string().nullable(),
  primary: z.boolean(),
  writable: z.boolean(),
  timeZone: z.string().nullable(),
});

/** The server arguments of a creation: the snapshot of the calendars, and the zone. */
const createServerArgsSchema = z.object({
  calendars: z.array(snapshotEntrySchema),
  timeZone: z.string().min(1),
});

/** The values before, as the server read them at the proposal: stamps in the zone. */
const beforeSchema = z.object({
  title: z.string().optional(),
  start: stampSchema,
  end: stampSchema,
  allDay: z.boolean(),
  location: z.string().optional(),
  description: z.string().optional(),
  calendarRef: calendarRefSchema,
  /**
   * The start the rule gives the occurrence, when it differs from `start` (an occurrence moved
   * elsewhere): what « following » cuts the series before.
   */
  originalStart: stampSchema.optional(),
  /** The rules of the event itself, when the identifier named the series itself. */
  recurrence: z.array(z.string()).optional(),
});

/** The server arguments of a change or a deletion: the snapshot, and the event it acts on. */
const targetServerArgsSchema = z.object({
  calendars: z.array(snapshotEntrySchema),
  timeZone: z.string().min(1),
  /** The Google id of the calendar the event sits in, frozen at the proposal. */
  calendarId: z.string().min(1),
  eventId: z.string().regex(EVENT_ID),
  /** The version of the event read at the proposal: what `If-Match` sends back. */
  etag: z.string().min(1),
  before: beforeSchema,
  /** The series the event belongs to, when it repeats: its id, its version, its rules. */
  series: z
    .object({
      id: z.string().min(1),
      etag: z.string().min(1),
      recurrence: z.array(z.string()),
      /** The zone the series' wall times are read in: its master's own, the calendar's otherwise. */
      zone: z.string().min(1).optional(),
      /** The hour the rule gave the occurrence, in the series' zone: the cut stands before it. */
      cut: stampSchema.optional(),
      /**
       * The original hour of the last occurrence the rule's `COUNT` brings, read once at the
       * proposal (`showDeleted`, from the occurrence on, bounded to two years and 730
       * occurrences): what the new series a « following » starts with is bounded by, whatever a
       * later attempt does — nothing is read again after the cut.
       */
      lastOriginal: stampSchema.optional(),
      /**
       * The original hours of the occurrences cancelled from the cut on (an occurrence deleted
       * « only this one » is a cancelled exception, without any EXDATE): the new series excludes
       * them, or they would come back.
       */
      cancelledAfter: z.array(stampSchema).optional(),
      /** Whether an occurrence from the cut on was changed apart: the card says what becomes of it. */
      movedAfter: z.boolean().optional(),
      /**
       * The days the move carries the series by, decided at the proposal: the exclusions, the
       * bound and the day of the week of the new series follow it.
       */
      dayShift: z.number().int().optional(),
    })
    .optional(),
});

/** The arguments of a creation. */
const createParameters = z.object({
  google: createServerArgsSchema.optional(),
  title: titleSchema.describe(
    `Title of the event, 1 to ${String(MAX_EVENT_TITLE_LENGTH)} characters, in the owner's language.`,
  ),
  start: stampSchema.describe(
    'Start, in the time zone of the primary calendar: `YYYY-MM-DDTHH:MM` local time, or ' +
      '`YYYY-MM-DD` alone for an all-day event.',
  ),
  end: stampSchema.describe(
    'End, in the same shape as the start. For an all-day event, the last day, included.',
  ),
  allDay: z.boolean().describe('Whether the event lasts whole days, with no hour.'),
  location: boundedSchema(MAX_EVENT_LOCATION_LENGTH)
    .optional()
    .describe('Where the event takes place, when the owner gave one.'),
  description: boundedSchema(MAX_EVENT_DESCRIPTION_LENGTH)
    .optional()
    .describe('Plain text the owner asked to put in the description, if any.'),
  calendar: calendarRefSchema
    .optional()
    .describe(
      'Reference of the calendar to create the event in (cal-…), one calendar_events listed as ' +
        "writable. The owner's primary calendar when left out.",
    ),
  repeat: z
    .preprocess(withoutNulls, calendarRepeatSchema)
    .nullish()
    .describe(
      'Only when the owner asks for an event that repeats: how it repeats, from the start on. ' +
        'Plain settings, never a rule: the server writes the rule. Left out, the event happens once.',
    ),
});

/** The arguments of a change. */
const updateParameters = z.object({
  google: targetServerArgsSchema.optional(),
  calendar: calendarRefSchema.describe(
    'Reference of the calendar the event sits in, as an earlier result of calendar_events gave it.',
  ),
  eventId: z
    .string()
    .regex(EVENT_ID)
    .describe('Identifier of the event, as calendar_events gave it.'),
  title: changeableTitleSchema
    .optional()
    .describe(
      `New title, 1 to ${String(MAX_EVENT_TITLE_LENGTH)} visible characters; an event always keeps a title.`,
    ),
  start: stampSchema.optional().describe('New start, like the one of a creation.'),
  end: stampSchema.optional().describe('New end, like the one of a creation.'),
  allDay: z
    .boolean()
    .optional()
    .describe('New all-day, when it changes; give the new times with it.'),
  location: changeableBoundedSchema(MAX_EVENT_LOCATION_LENGTH)
    .optional()
    .describe('New place; empty to clear it.'),
  description: changeableBoundedSchema(MAX_EVENT_DESCRIPTION_LENGTH)
    .optional()
    .describe('New description, plain text; empty to clear it.'),
  moveTo: calendarRefSchema
    .optional()
    .describe(
      'Reference of the calendar to move the event to, one the owner named. An occurrence of an ' +
        'event that repeats cannot move.',
    ),
  scope: z
    .enum(['one', 'following'])
    .optional()
    .describe(
      'For an event that repeats: this occurrence alone (`one`, the default), or it and the ones ' +
        'after it (`following`). Never the whole series.',
    ),
});

/** The arguments of a deletion. */
const deleteParameters = z.object({
  google: targetServerArgsSchema.optional(),
  calendar: calendarRefSchema.describe(
    'Reference of the calendar the event sits in, as an earlier result of calendar_events gave it.',
  ),
  eventId: z
    .string()
    .regex(EVENT_ID)
    .describe('Identifier of the event, as calendar_events gave it.'),
  scope: z
    .enum(['one', 'following'])
    .optional()
    .describe(
      'For an event that repeats: this occurrence alone (`one`, the default), or it and the ones ' +
        'after it (`following`). Never the whole series.',
    ),
});

type CreateArgs = z.output<typeof createParameters>;
type UpdateArgs = z.output<typeof updateParameters>;
type DeleteArgs = z.output<typeof deleteParameters>;
type TargetServerArgs = z.output<typeof targetServerArgsSchema>;

/** The lists of the calendars the model may name, for a refusal that helps it back on its feet. */
function writableList(snapshot: CalendarSnapshot): string {
  return snapshot.calendars
    .filter(({ writable }) => writable)
    .map(({ ref }) => ref)
    .join(', ');
}

/**
 * The coherence of the times a creation or a change brings: shapes of the stamps, the end after
 * the start, 31 days at most, an all-day event on days alone. Checked before anything is read
 * from Google, and again at every card: a message fixed for the model, a 400 in French for an
 * edit from the app.
 */
function assertCoherent(
  start: string,
  end: string,
  allDay: boolean,
  zone: string,
  forModel: string,
  forOwner: string,
): { startInstant: number; endInstant: number } {
  const period = periodOf(start, end, allDay, zone);
  if (period === undefined || daySpan(period.startInstant, period.endInstant) > MAX_EVENT_DAYS) {
    throw new ProposalRefusal(
      `${forModel} ${INCOHERENT_PERIOD}`,
      `${forOwner} ${INCOHERENT_PERIOD_FOR_OWNER}`,
    );
  }
  return period;
}

/** The window of the run of a confirmed write: the caller's signal, and a cap of its own. */
async function underExecutionDeadline(
  context: ToolContext,
  work: (signal: AbortSignal) => Promise<ToolResult>,
): Promise<ToolResult> {
  const timers = context.timers ?? systemTimers;
  const cap = new AbortController();
  const timer = timers.setTimeout(() => {
    cap.abort(new Error('Execution deadline.'));
  }, CALENDAR_EXECUTION_TIMEOUT_MS);
  try {
    return await work(AbortSignal.any([context.signal, cap.signal]));
  } catch (error) {
    if (cap.signal.aborted && !context.signal.aborted) {
      return { ok: false, error: TIMEOUT, outage: true, failure: 'outage' };
    }
    throw error;
  } finally {
    timers.clearTimeout(timer);
  }
}

/**
 * The card title and the detail of a creation, as the owner reads them: the same lines the card
 * shows, complete, for an app that does not know the calendar part of the card.
 */
function createDetail(
  args: CreateArgs,
  entry: SnapshotEntry,
  overlaps: CalendarCard['overlaps'],
  recurrence: string | undefined,
  unchecked: UncheckedCalendars | undefined,
): string {
  const where = args.location === undefined ? '' : `, à ${args.location}`;
  const event = args.allDay
    ? 'toute la journée'
    : `de ${frenchTime(args.start)} à ${frenchTime(args.end)}`;
  const day =
    args.allDay && args.start !== args.end
      ? `du ${frenchDay(args.start)} au ${frenchDay(args.end)}`
      : `le ${frenchDay(args.start.slice(0, 10))}`;
  const lines = [
    `Créer « ${args.title} » ${day}, ${event}${where} (agenda ${entry.name}).`,
    ...(recurrence === undefined ? [] : [`Répétition : ${recurrence}.`]),
    ...(args.description === undefined ? [] : [`Description : ${args.description}`]),
    ...(overlaps === undefined ? [] : [overlapsLine(overlaps, recurrence !== undefined)]),
    ...(unchecked === undefined ? [] : [uncheckedLine(unchecked)]),
  ];
  return lines.join('\n');
}

/**
 * The tool that proposes a creation in the owner's Google Calendar. A `write` tool: the call of
 * the model only proposes it; confirmed, the event is created, once whatever the attempts — its
 * identifier comes from the action's own, so a second attempt after a lost answer finds it
 * already created, and answers with its link instead of creating it again.
 */
export function createCalendarCreateTool({
  calendar,
  appConnect = false,
}: {
  calendar: WritableCalendarClient;
  /** Google can be connected again from the app: the agenda lost says so (#570). */
  appConnect?: boolean;
}): ToolDefinition<typeof createParameters> {
  const definition: ToolDefinition<typeof createParameters> = {
    name: CALENDAR_CREATE_TOOL_NAME,
    // The address of the event is for the app alone: it carries the calendar's identifier.
    urlForAppOnly: true,
    description:
      "Propose an event to create in the owner's Google Calendar. Nothing is created: the owner " +
      'reads it on a card, may edit it, and creates it. Times are local, in the time zone ' +
      'calendar_events gave (`timeZone`), with no offset. Read the day with calendar_events ' +
      'before proposing, so the card can say what the new event would overlap. The event takes ' +
      'no reminder (the defaults of the calendar hold), no guest and no video call; no mail is ' +
      'ever sent about it. Never say it is done: the owner confirms it on the card first.',
    parameters: createParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: SERVER_ARGS_KEY,
      collect: async ({ signal }) => {
        try {
          const calendars = await calendar.listCalendars(signal);
          return snapshotOf(
            calendars,
            calendarRefs(calendars.map(({ id }) => id)),
          ) as unknown as JSONValue;
        } catch (error) {
          if (error instanceof GoogleError) throw proposalUnavailableOf(error, appConnect);
          throw error;
        }
      },
    },
    proposal: async (rawArgs, context) => {
      const { signal } = context;
      const args = rawArgs as CreateArgs;
      const snapshot = args.google;
      if (snapshot === undefined)
        throw new Error(`No server arguments: ${CALENDAR_CREATE_TOOL_NAME}`);
      const zone = snapshot.timeZone;
      const entry =
        args.calendar === undefined ? defaultWritableOf(snapshot) : byRef(snapshot, args.calendar);
      if (!entry?.writable) {
        throw new ProposalRefusal(
          `${UNKNOWN_CALENDAR} The writable calendars: ${writableList(snapshot)}.`,
          UNKNOWN_CALENDAR_FOR_OWNER,
        );
      }
      assertCoherent(
        args.start,
        args.end,
        args.allDay,
        zone,
        `Not proposed: the event « ${args.title} » does not hold together.`,
        `L'événement « ${args.title} » ne tient pas debout.`,
      );
      const repeat = args.repeat ?? undefined;
      const problem =
        repeat === undefined ? undefined : repeatProblem(repeat, args.start, args.end, args.allDay);
      if (problem !== undefined) {
        throw new ProposalRefusal(
          `Not proposed: the repetition of « ${args.title} » does not hold together: ${REPEAT_PROBLEMS[problem].forModel}`,
          `La répétition de « ${args.title} » ne tient pas debout : ${REPEAT_PROBLEMS[problem].forOwner}`,
        );
      }
      // An event that repeats: the overlaps are looked for on its first occurrences.
      const slots =
        repeat === undefined
          ? [{ start: args.start, end: args.end }]
          : firstOccurrences(repeat, args, zone, REPEAT_OVERLAP_OCCURRENCES);
      const found = await overlapsForSlots(
        calendar,
        snapshot,
        slots,
        args.allDay,
        {},
        signal,
        appConnect,
      );
      const unread = found.unchecked;
      const overlaps = withProposalOverlaps(
        found.overlaps,
        proposalOverlaps(
          context.actions.proposedSoFar?.() ?? [],
          context.actionId,
          slots,
          args.allDay,
          zone,
          found.standing,
        ),
      );
      const recurrence = repeat === undefined ? undefined : repeatText(repeat, args.start);
      const unchecked = uncheckedOf(unread);
      const event: CalendarCardEvent = {
        title: args.title,
        start: args.start,
        end: args.end,
        allDay: args.allDay,
        ...(args.location === undefined ? {} : { location: args.location }),
        ...(args.description === undefined ? {} : { description: args.description }),
        calendar: cardCalendarOf(entry),
      };
      return {
        title: `Nouvel événement : ${args.title}`,
        detail: createDetail(args, entry, overlaps, recurrence, unchecked),
        calendar: {
          operation: 'create',
          event,
          ...(recurrence === undefined ? {} : { recurrence }),
          ...(overlaps === undefined ? {} : { overlaps }),
          ...(unchecked === undefined ? {} : { uncheckedCalendars: unchecked }),
          writableCalendars: writableCalendarsOf(snapshot),
          timeZone: zone,
        },
      };
    },
    proposedNote: (proposal, rawArgs) => {
      const card = (proposal as { calendar?: CalendarCard }).calendar;
      const overlaps = card?.overlaps;
      const args = rawArgs as CreateArgs;
      const repeat = args.repeat ?? undefined;
      // As many occurrences as the card looked at: four at most, fewer when the repetition
      // stops sooner.
      const looked =
        repeat === undefined || args.google === undefined
          ? 1
          : firstOccurrences(repeat, args, args.google.timeZone, REPEAT_OVERLAP_OCCURRENCES).length;
      const what =
        looked === 1
          ? 'The new event overlaps'
          : `The first ${String(looked)} occurrences of the new event overlap`;
      return {
        ...(overlaps === undefined
          ? {}
          : {
              untrustedOverlaps:
                `${what} ${String(overlaps.count)} event(s) in the calendars: ` +
                overlaps.items
                  .map(({ title, start, end }) => `${title} (${start}–${end})`)
                  .join(', ') +
                '. Say it to the owner; it never blocks the creation.',
            }),
        ...uncheckedNote(card?.uncheckedCalendars),
      };
    },
    execute: async (args, context): Promise<ToolResult> => {
      const { actionId } = context;
      if (actionId === undefined) return { ok: false, error: NO_ACTION };
      return underExecutionDeadline(context, async (signal) => {
        const snapshot = args.google;
        if (snapshot === undefined) return { ok: false, error: NO_ACTION };
        const entry =
          args.calendar === undefined
            ? defaultWritableOf(snapshot)
            : byRef(snapshot, args.calendar);
        if (!entry?.writable) {
          return { ok: false, error: 'The calendar of the action is unknown.' };
        }
        const id = eventIdForAction(actionId);
        const repeat = args.repeat ?? undefined;
        const body = {
          id,
          summary: args.title,
          start: args.allDay
            ? { date: args.start }
            : { dateTime: `${args.start}:00`, timeZone: snapshot.timeZone },
          end: args.allDay
            ? { date: dayAfter(args.end) }
            : { dateTime: `${args.end}:00`, timeZone: snapshot.timeZone },
          ...(args.location === undefined ? {} : { location: args.location }),
          ...(args.description === undefined ? {} : { description: args.description }),
          ...(repeat === undefined
            ? {}
            : { recurrence: [repeatRule(repeat, args.start, args.allDay, snapshot.timeZone)] }),
        };
        try {
          const created = await calendar.insertEvent(entry.id, body, signal);
          return doneCreate(created);
        } catch (error) {
          if (error instanceof GoogleError && error.status === 409) {
            // The first attempt created it, its answer lost: read it back, and answer with it.
            try {
              return doneCreate(await calendar.getEvent(entry.id, id, signal));
            } catch (readError) {
              return writeFailureOf(readError, signal, appConnect);
            }
          }
          return writeFailureOf(error, signal, appConnect);
        }
      });
    },
  };
  return definition;
}

/** The result of a creation: its label, and its link when Google gave one that may be shown. */
function doneCreate(created: CalendarEvent | undefined): ToolResult {
  const url = resultLink(created?.htmlLink);
  return {
    ok: true,
    value: { label: 'Événement créé', ...(url === undefined ? {} : { url }) },
  };
}

/**
 * The stamp of a start or an end of an event Google holds, in the zone the tools follow. For an
 * all-day event, the start is its first day and the end its last day, included — Google's own end
 * is the day after.
 */
function stampOfEvent(
  given: { date?: string | undefined; dateTime?: string | undefined },
  zone: string,
  end: boolean,
): string | undefined {
  if (given.date !== undefined) return end ? dayBefore(given.date) : given.date;
  return stampOf(given.dateTime, zone);
}

/**
 * What the server collects for a change or a deletion: the snapshot of the calendars, and the
 * event the arguments name, read in full — its version, its values, and the series it belongs to
 * when it repeats. Everything the arguments themselves need to carry the action out, so that no
 * request to Google is ever needed again to build the card. The calendar and the event are
 * frozen: a card built for one event never acts on another.
 */
async function collectTarget(
  calendar: WritableCalendarClient,
  context: ToolContext,
  modelArgs: unknown,
  /** Whether the action reads the occurrences from the cut on: a change does, a deletion does not — it cuts the series and needs no more. */
  occurrences: boolean,
  appConnect: boolean,
): Promise<JSONValue> {
  const {
    calendar: ref,
    eventId,
    scope,
    start: givenStart,
    allDay: givenAllDay,
  } = modelArgs as {
    calendar: string;
    eventId: string;
    scope?: 'one' | 'following';
    start?: string;
    allDay?: boolean;
  };
  try {
    const { signal } = context;
    const calendars = await calendar.listCalendars(signal);
    const snapshot = snapshotOf(calendars, calendarRefs(calendars.map(({ id }) => id)));
    const entry = byRef(snapshot, ref);
    if (!entry?.writable) {
      throw new ProposalRefusal(
        `${UNKNOWN_CALENDAR} The writable calendars: ${writableList(snapshot)}.`,
        UNKNOWN_CALENDAR_FOR_OWNER,
      );
    }
    const event = await calendar.getEvent(entry.id, eventId, signal);
    if (event === undefined) {
      throw new ProposalRefusal(EVENT_NOT_FOUND, EVENT_NOT_FOUND_FOR_OWNER);
    }
    if (event.status === 'cancelled') {
      throw new ProposalRefusal(CANCELLED_EVENT, CANCELLED_EVENT_FOR_OWNER);
    }
    if (event.self !== undefined && !event.self.organizer) {
      throw new ProposalRefusal(INVITATION, INVITATION_FOR_OWNER);
    }
    const zone = snapshot.timeZone;
    let movedAfterCut = false;
    const allDay = event.start.date !== undefined;
    const start = stampOfEvent(event.start, zone, false);
    const end = stampOfEvent(event.end, zone, true);
    if (start === undefined || end === undefined) {
      throw new ProposalRefusal(UNREADABLE_EVENT, UNREADABLE_EVENT_FOR_OWNER);
    }
    let series: TargetServerArgs['series'];
    let master: CalendarEvent | undefined;
    if (event.recurringEventId !== undefined) {
      const read = await calendar.getEvent(entry.id, event.recurringEventId, signal);
      if (read !== undefined) {
        master = read;
        // The series has a zone of its own, the one its master gives its wall times in: the cut
        // and the bound are read in it, not in the zone of the card.
        const seriesZone = read.start.timeZone ?? entry.timeZone ?? zone;
        const cut = stampOfGiven(event.originalStartTime ?? event.start, seriesZone);
        series = {
          id: event.recurringEventId,
          etag: read.etag,
          recurrence: read.recurrence ?? [],
          ...(cut === undefined ? {} : { zone: seriesZone, cut }),
        };
        // « Tous les suivants » reads the occurrences the series still brings from the
        // occurrence on, once, the deleted ones included (`showDeleted`): the bound of the new
        // series, and the ones cancelled or changed apart from the cut on, are frozen here —
        // never read again, so that a later attempt, even one cut short and retried, freezes
        // the very same thing. « Seulement celui-ci » needs none of it, and a deletion needs
        // none either: it cuts the series, and no new series is born from it.
        if (occurrences && scope === 'following' && cut !== undefined) {
          // What the change asks the occurrences to become: the kind (a whole day, or an hour)
          // and the day the series is carried to. Everything is decided here, before anything
          // is read, for the card says it and the run only repeats it.
          const newAllDay =
            givenAllDay ?? (givenStart === undefined ? allDay : !givenStart.includes('T'));
          if (newAllDay !== allDay) {
            throw new ProposalRefusal(ALL_DAY_SWITCH, ALL_DAY_SWITCH_FOR_OWNER);
          }
          // The days the move counts: the day the new series starts on, in the zone of the
          // series, from the day the occurrence acted on held. A whole day is carried by its
          // dates alone, whatever the zone the instants would read it in.
          let dayShift = 0;
          if (givenStart !== undefined && !newAllDay) {
            const instant = instantOfStamp(givenStart, zone);
            const inSeries =
              instant === undefined
                ? undefined
                : stampOf(new Date(instant).toISOString(), seriesZone);
            dayShift =
              inSeries === undefined ? 0 : daysBetween(cut.slice(0, 10), inSeries.slice(0, 10));
          } else if (givenStart !== undefined) {
            dayShift = daysBetween(cut.slice(0, 10), givenStart.slice(0, 10));
          }
          if (dayShift !== 0 && !movableToAnotherDay(read.recurrence ?? [])) {
            throw new ProposalRefusal(ANOTHER_DAY, ANOTHER_DAY_FOR_OWNER);
          }
          const begin = (instantOfStamp(cut, seriesZone) ?? Number.NaN) - 1_000;
          if (Number.isNaN(begin)) {
            throw new ProposalRefusal(UNREADABLE_LAST, UNREADABLE_LAST_FOR_OWNER);
          }
          // A rule with a `COUNT` is read whole, without a window: its last occurrence may
          // stand years after the two years an endless series is read in. The others are read
          // over two years, and nothing is deduced from what a window cuts.
          const countRule = (read.recurrence ?? []).find((line) => /^RRULE:.*COUNT=/i.test(line));
          const read2 = await calendar.instances(
            entry.id,
            read.id,
            {
              timeMin: new Date(begin).toISOString(),
              ...(countRule === undefined
                ? { timeMax: new Date(begin + 2 * 366 * 24 * 3_600_000).toISOString() }
                : {}),
              showDeleted: true,
            },
            signal,
          );
          if (countRule !== undefined && read2.more) {
            throw new ProposalRefusal(TOO_MANY_OCCURRENCES, TOO_MANY_OCCURRENCES_FOR_OWNER);
          }
          const sorted = read2.events
            .map((one) => ({ at: instantOfEvent(one.originalStartTime ?? one.start), one }))
            .filter(
              (entry2): entry2 is { at: number; one: CalendarEvent } => entry2.at !== undefined,
            )
            .sort((left, right) => left.at - right.at);
          if (countRule !== undefined) {
            const last = sorted.at(-1)?.one;
            const stamp =
              last === undefined
                ? undefined
                : stampOfGiven(last.originalStartTime ?? last.start, seriesZone);
            if (stamp === undefined) {
              throw new ProposalRefusal(UNREADABLE_LAST, UNREADABLE_LAST_FOR_OWNER);
            }
            // The bound stands on the occurrence the action acts on or after it: before, the
            // new series would end before it begins — refuse, rather than lose occurrences.
            if (
              (instantOfStamp(stamp, seriesZone) ?? Number.NaN) <
              (instantOfStamp(cut, seriesZone) ?? Number.NaN)
            ) {
              throw new ProposalRefusal(UNREADABLE_LAST, UNREADABLE_LAST_FOR_OWNER);
            }
            series = { ...series, lastOriginal: stamp };
          }
          const cancelledAfter = sorted
            .filter(({ one }) => one.status === 'cancelled' && one.originalStartTime !== undefined)
            .map(({ one }) => stampOfGiven(one.originalStartTime ?? {}, seriesZone))
            .filter((stamp): stamp is string => stamp !== undefined);
          if (cancelledAfter.length > 0) {
            series = { ...series, cancelledAfter };
          }
          // An occurrence changed apart after the cut — its hour moved, or a field of its own
          // that the series does not hold: the new series brings its slot back at the settings
          // of the series. The one the action acts on is not one of them; the card says it,
          // before the owner decides. The length is judged by the wall times the series gives,
          // not by the instants, so that a series that crosses a change of clock is not read as
          // changed; a place or a description the series holds, gone from the occurrence, is a
          // change apart too.
          const cutAt = instantOfStamp(cut, seriesZone) ?? Number.NaN;
          const wallMinutes = (instant: number | undefined): number | undefined => {
            const stamp =
              instant === undefined
                ? undefined
                : stampOf(new Date(instant).toISOString(), seriesZone);
            if (stamp === undefined || stamp.length < 16) return undefined;
            // On the wall clock of the zone, days counted: an occurrence carried to a whole day
            // more is a change apart too.
            const at = Date.parse(`${stamp.slice(0, 16)}:00Z`) / 60_000;
            return Number.isNaN(at) ? undefined : at;
          };
          const spanOfEvent = (one: CalendarEvent): number | undefined => {
            const begin = wallMinutes(instantOfEvent(one.start));
            const finish = wallMinutes(instantOfEvent(one.end));
            return begin === undefined || finish === undefined ? undefined : finish - begin;
          };
          const masterSpan = spanOfEvent(read);
          movedAfterCut = sorted.some(
            ({ at, one }) =>
              at > cutAt &&
              one.status !== 'cancelled' &&
              one.originalStartTime !== undefined &&
              (instantOfEvent(one.start) !== instantOfEvent(one.originalStartTime) ||
                (masterSpan !== undefined &&
                  spanOfEvent(one) !== undefined &&
                  spanOfEvent(one) !== masterSpan) ||
                one.summary !== read.summary ||
                one.location !== read.location ||
                one.description !== read.description),
          );
          if (movedAfterCut) {
            series = { ...series, movedAfter: true };
          }
          // The days the move counts, decided once here — zero when the change moves no day, the
          // reference being the slot the rule gave the occurrence — and carried by the run as it
          // was decided, never computed again.
          series = { ...series, dayShift };
        }
      }
    }
    // What Google holds may be long, or oddly empty: bounded to what the card may show, so that
    // the values before never break the card of an action. For a change « tous les suivants »,
    // the title, the place and the description are the ones the series holds, whatever the
    // occurrence carried apart — even when the series holds none; « seulement celle-ci » keeps
    // the occurrence's own.
    const shown = occurrences && scope === 'following' ? master : undefined;
    const title = shortened(
      (shown === undefined ? (event.summary ?? '') : (shown.summary ?? '')).trim(),
      MAX_EVENT_TITLE_LENGTH,
    );
    const rawLocation = shown === undefined ? event.location : shown.location;
    const location =
      rawLocation === undefined
        ? undefined
        : shortened(rawLocation.trim(), MAX_EVENT_LOCATION_LENGTH);
    const description = shortened(
      (shown === undefined ? (event.description ?? '') : (shown.description ?? '')).trim(),
      MAX_EVENT_DESCRIPTION_LENGTH,
    );
    const originalStart =
      event.originalStartTime === undefined
        ? undefined
        : stampOfEvent(event.originalStartTime, zone, false);
    // For a change « tous les suivants », what the new series starts from is the slot the rule
    // gave the occurrence, not the one the occurrence was moved to or stretched to: a change
    // that moves no hour must not carry the change of the occurrence into the whole series to
    // come. The length is the one the series master holds. The card describes what will really
    // be written, horaire and day of the series to come.
    let beforeStart = start;
    let beforeEnd = end;
    if (shown !== undefined && originalStart !== undefined) {
      beforeStart = originalStart;
      if (allDay) {
        const masterStart = stampOfEvent(shown.start, zone, false);
        const masterEnd = stampOfEvent(shown.end, zone, true);
        beforeEnd =
          masterStart === undefined || masterEnd === undefined
            ? end
            : shiftedDay(
                originalStart,
                daysBetween(masterStart.slice(0, 10), masterEnd.slice(0, 10)),
              );
      } else {
        // The length the series holds is read on the wall clock, as the checks of a change
        // apart read it: the end of the slot stands at the hour the series ends its
        // occurrences at, whatever a change of clock puts between the two.
        const at = instantOfStamp(originalStart, zone);
        const wallMinuteOf = (instant: number | undefined): number | undefined => {
          const stamp =
            instant === undefined ? undefined : stampOf(new Date(instant).toISOString(), zone);
          if (stamp === undefined || stamp.length < 16) return undefined;
          const minute = Date.parse(`${stamp.slice(0, 16)}:00Z`) / 60_000;
          return Number.isNaN(minute) ? undefined : minute;
        };
        const masterStart = instantOfEvent(shown.start);
        const masterEnd = instantOfEvent(shown.end);
        const begin = wallMinuteOf(masterStart);
        const finish = wallMinuteOf(masterEnd);
        let lasts = Number.NaN;
        if (
          begin !== undefined &&
          finish !== undefined &&
          masterStart !== undefined &&
          masterEnd !== undefined
        ) {
          lasts = (finish - begin) * 60_000;
        }
        beforeEnd =
          at === undefined || Number.isNaN(lasts)
            ? end
            : new Date(Date.parse(`${originalStart.slice(0, 16)}:00Z`) + lasts)
                .toISOString()
                .slice(0, 16);
      }
    }
    return {
      calendars: snapshot.calendars,
      timeZone: zone,
      calendarId: entry.id,
      eventId,
      etag: event.etag,
      before: {
        ...(title === '' ? {} : { title }),
        start: beforeStart,
        end: beforeEnd,
        allDay,
        ...(location === undefined || location === '' ? {} : { location }),
        ...(description === '' ? {} : { description }),
        calendarRef: entry.ref,
        ...(originalStart === undefined ? {} : { originalStart }),
        ...(event.recurrence === undefined ? {} : { recurrence: event.recurrence }),
      },
      ...(series === undefined ? {} : { series }),
    } as unknown as JSONValue;
  } catch (error) {
    if (error instanceof ProposalRefusal || error instanceof ProposalUnavailable) throw error;
    if (error instanceof GoogleError) throw proposalUnavailableOf(error, appConnect);
    throw error;
  }
}

/** What the model learns of the calendars whose overlaps could not be read: to say it. */
function uncheckedNote(unchecked: UncheckedCalendars | undefined): Record<string, string> {
  if (unchecked === undefined) return {};
  const rest = unchecked.count - unchecked.names.length;
  const others = rest === 0 ? '' : ` and ${String(rest)} ${rest === 1 ? 'other' : 'others'}`;
  return {
    untrustedUncheckedCalendars:
      `The overlaps could not be read in these calendars: ${unchecked.names.join(', ')}${others}. ` +
      'Say it to the owner.',
  };
}

/** The overlaps of a period, the breakdown of Google turned into the unavailability of a card. */
async function overlapsForCard(
  calendar: WritableCalendarClient,
  snapshot: CalendarSnapshot,
  start: string,
  end: string,
  allDay: boolean,
  exclude: {
    calendarId?: string | undefined;
    eventId?: string | undefined;
    seriesId?: string | undefined;
  },
  signal: AbortSignal,
  appConnect: boolean,
): Promise<SlotsOverlaps> {
  return overlapsForSlots(
    calendar,
    snapshot,
    [{ start, end }],
    allDay,
    exclude,
    signal,
    appConnect,
  );
}

/** The same, over several slots: the first occurrences of a new event that repeats. */
async function overlapsForSlots(
  calendar: WritableCalendarClient,
  snapshot: CalendarSnapshot,
  slots: readonly { start: string; end: string }[],
  allDay: boolean,
  exclude: Parameters<typeof overlapsOfSlots>[5],
  signal: AbortSignal,
  appConnect: boolean,
): Promise<SlotsOverlaps> {
  try {
    return await overlapsOfSlots(
      calendar,
      snapshot,
      slots,
      allDay,
      snapshot.timeZone,
      exclude,
      signal,
    );
  } catch (error) {
    if (error instanceof GoogleError) throw proposalUnavailableOf(error, appConnect);
    throw error;
  }
}

/** The refusal for a card whose calendar or event would change: the card acts on one event. */
function frozenRefusal(): ProposalRefusal {
  return new ProposalRefusal(FROZEN_ARGUMENTS, FROZEN_ARGUMENTS_FOR_OWNER);
}

/** The snapshot of the server arguments of a change or a deletion, as the helpers read it. */
function snapshotOfTarget(snapshot: TargetServerArgs): CalendarSnapshot {
  return { calendars: snapshot.calendars, timeZone: snapshot.timeZone };
}

/** The event of the server arguments, as the card and the run read it. */
function targetOf(snapshot: TargetServerArgs): SnapshotEntry | undefined {
  return byId(snapshotOfTarget(snapshot), snapshot.calendarId);
}

/**
 * The checks of a change or a deletion, shared by their cards: the calendar and the event frozen,
 * the calendar writable, the scope one the event allows, and the coherence of the merged values
 * of a change. Whatever fails throws the refusal it answers for.
 */
function assertTarget(
  args: UpdateArgs | DeleteArgs,
  snapshot: TargetServerArgs,
): {
  entry: SnapshotEntry;
  series: NonNullable<TargetServerArgs['series']> | undefined;
  scope: 'one' | 'following';
} {
  const entry = targetOf(snapshot);
  if (!entry?.writable) {
    throw new ProposalRefusal(
      `${UNKNOWN_CALENDAR} The writable calendars: ${writableList(snapshotOfTarget(snapshot))}.`,
      UNKNOWN_CALENDAR_FOR_OWNER,
    );
  }
  if (byRef(snapshotOfTarget(snapshot), args.calendar)?.id !== snapshot.calendarId) {
    throw frozenRefusal();
  }
  if (args.eventId !== snapshot.eventId) throw frozenRefusal();
  const scope = args.scope ?? 'one';
  const series = snapshot.series;
  // The identifier named the series itself, not one of its occurrences: no scope makes sense on
  // it, « one » would act on every occurrence at once, « following » on nothing.
  if (
    snapshot.before.recurrence !== undefined ||
    (args.scope !== undefined && series === undefined)
  ) {
    throw new ProposalRefusal(SCOPE_NEEDS_AN_INSTANCE, SCOPE_NEEDS_AN_INSTANCE_FOR_OWNER);
  }
  return { entry, series, scope };
}

/** The values of the event as the change leaves them: the before, with what the card changes. */
function mergedValues(
  args: UpdateArgs,
  snapshot: TargetServerArgs,
): {
  title: string | undefined;
  start: string;
  end: string;
  allDay: boolean;
  location: string | undefined;
  description: string | undefined;
} {
  const { before } = snapshot;
  return {
    title: args.title ?? before.title,
    start: args.start ?? before.start,
    end: args.end ?? before.end,
    allDay: args.allDay ?? before.allDay,
    location:
      args.location === undefined
        ? before.location
        : args.location === ''
          ? undefined
          : args.location,
    description:
      args.description === undefined
        ? before.description
        : args.description === ''
          ? undefined
          : args.description,
  };
}

/** What a change of the fields alone sends to Google: the fields that change, alone. */
function patchOf(
  args: UpdateArgs,
  snapshot: TargetServerArgs,
  zone: string,
): {
  summary?: string;
  start?: { date?: string | null; timeZone?: string; dateTime?: string | null };
  end?: { date?: string | null; timeZone?: string; dateTime?: string | null };
  location?: string;
  description?: string;
} {
  const patch: ReturnType<typeof patchOf> = {};
  const { before } = snapshot;
  if (args.title !== undefined && args.title !== (before.title ?? '')) patch.summary = args.title;
  // The kind the event takes after the change: what the arguments ask, else what it was.
  const allDay = args.allDay ?? before.allDay;
  if (args.start !== undefined && args.start !== before.start) {
    // An all-day event takes dates alone; a timed one takes its wall time and its zone. Google's
    // patch merges the objects: the field of the other kind goes as null, so that it is cleared.
    patch.start = allDay
      ? { date: args.start, ...(before.allDay ? {} : { dateTime: null }) }
      : {
          dateTime: `${args.start}:00`,
          timeZone: zone,
          ...(before.allDay ? { date: null } : {}),
        };
  }
  if (args.end !== undefined && args.end !== before.end) {
    // Google ends an all-day event on the day after its last: the end asked is the last day.
    patch.end = allDay
      ? { date: dayAfter(args.end), ...(before.allDay ? {} : { dateTime: null }) }
      : { dateTime: `${args.end}:00`, timeZone: zone, ...(before.allDay ? { date: null } : {}) };
  }
  if (args.location !== undefined && args.location !== (before.location ?? ''))
    patch.location = args.location;
  if (args.description !== undefined && args.description !== (before.description ?? '')) {
    patch.description = args.description;
  }
  return patch;
}

/** Whether an event read back holds the values the action asked for: an earlier attempt did it. */
function matches(
  read: CalendarEvent,
  requested: {
    title: string | undefined;
    start: string;
    end: string;
    allDay: boolean;
    location: string | undefined;
    description: string | undefined;
  },
  zone: string,
): boolean {
  const start = stampOfEvent(read.start, zone, false);
  const end = stampOfEvent(read.end, zone, true);
  return (
    (read.summary ?? undefined) === (requested.title ?? undefined) &&
    start === requested.start &&
    end === requested.end &&
    (read.start.date !== undefined) === requested.allDay &&
    (read.location ?? undefined) === (requested.location ?? undefined) &&
    (read.description ?? undefined) === (requested.description ?? undefined)
  );
}

/**
 * The wall stamp of a start Google gave, for the series' own zone: a wall time that carries no
 * offset stands in the zone the event gives it (the series' own) and is taken as it stands; a
 * wall time with an offset is converted into the zone given.
 */
function stampOfGiven(
  given: { date?: string; dateTime?: string; timeZone?: string },
  zone: string,
): string | undefined {
  if (given.date !== undefined) return given.date;
  const wall = given.dateTime;
  if (wall === undefined) return undefined;
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(wall)) return stampOf(wall, zone);
  return wall.slice(0, 16);
}

/** What the owner reads when occurrences of the series were changed apart after the cut. */
const MOVED_AFTER_CUT =
  'Les occurrences modifiées à part après cette date reprendront les réglages de la série.';

/** The card title and the detail of a change, as the owner reads them. */
function updateDetail(
  merged: ReturnType<typeof mergedValues>,
  entry: SnapshotEntry,
  destination: SnapshotEntry | undefined,
  before: TargetServerArgs['before'],
  recurrence: string | undefined,
  scope: 'one' | 'following',
  movedAfterCut: boolean,
  overlaps: CalendarCard['overlaps'],
  /** The zone the card reads the times in, and the one the series gives its own. */
  zone: string,
  seriesZone: string,
): string {
  // The day a move counts is judged in the zone the series gives its times in: the day the
  // series to come stands on, not the one the zone of the card happens to read.
  const dayOf = (values: { start: string; allDay: boolean }): string => {
    if (values.allDay) return values.start.slice(0, 10);
    const instant = instantOfStamp(values.start, zone);
    const inSeries =
      instant === undefined ? undefined : stampOf(new Date(instant).toISOString(), seriesZone);
    return (inSeries ?? values.start).slice(0, 10);
  };
  const changes: string[] = [];
  if (merged.title !== before.title) {
    changes.push(`le titre devient « ${merged.title ?? '(sans titre)'} »`);
  }
  // The hours of the change are told in the zone the series gives its own, and the card says
  // so when it is not the one the agenda reads.
  const shortSpan = (values: { start: string; end: string; allDay: boolean }): string => {
    if (values.allDay) return 'toute la journée';
    if (seriesZone === zone) return shortSpanOf(values);
    const at = (stamp: string): string => {
      const instant = instantOfStamp(stamp, zone);
      return instant === undefined
        ? stamp
        : (stampOf(new Date(instant).toISOString(), seriesZone) ?? stamp);
    };
    return `${frenchTime(at(values.start))}–${frenchTime(at(values.end))}`;
  };
  const zoneSaid = seriesZone === zone ? '' : `, à l'heure de la série (${seriesZone})`;
  if (
    merged.start !== before.start ||
    merged.end !== before.end ||
    merged.allDay !== before.allDay
  ) {
    // Carried to another day, the same kind apart: the card names the days. Otherwise the two
    // spans stand side by side, told short (« 14 h–15 h »).
    const beforeDay = dayOf(before);
    const mergedDay = dayOf(merged);
    const dayMoved = merged.allDay === before.allDay && beforeDay !== mergedDay;
    changes.push(
      dayMoved && merged.allDay
        ? `l'horaire passe du ${frenchDay(beforeDay)} au ${frenchDay(mergedDay)}${zoneSaid}`
        : dayMoved
          ? `l'horaire passe du ${frenchWeekday(beforeDay)} ${shortSpan(before)} au ${frenchWeekday(mergedDay)} ${shortSpan(merged)}${zoneSaid}`
          : `l'horaire passe de ${before.allDay ? spanOf(before) : shortSpan(before)} à ${merged.allDay ? spanOf(merged) : shortSpan(merged)}${zoneSaid}`,
    );
  }
  if (merged.location !== before.location) {
    changes.push(
      merged.location === undefined
        ? 'le lieu est retiré'
        : `le lieu devient « ${merged.location} »`,
    );
  }
  if (merged.description !== before.description) {
    changes.push(
      merged.description === undefined
        ? 'la description est retirée'
        : `la description devient « ${merged.description} »`,
    );
  }
  if (destination !== undefined) changes.push(`l'événement va dans l'agenda ${destination.name}`);
  const where = merged.location === undefined ? '' : `, à ${merged.location}`;
  const lines = [
    `Modifier « ${merged.title ?? '(sans titre)'} » : ${
      changes.length === 0 ? 'rien ne change' : changes.join(', ')
    }.`,
    `Événement : le ${frenchDay(merged.start.slice(0, 10))}, ${spanOf(merged)}${where} (agenda ${
      (destination ?? entry).name
    }).`,
    ...(merged.description === undefined ? [] : [`Description : ${merged.description}`]),
    ...(recurrence === undefined
      ? []
      : [
          `Se répète : ${recurrence}. L'action porte sur ${
            scope === 'one' ? 'cette occurrence seule' : 'cette occurrence et toutes les suivantes'
          }.`,
        ]),
    ...(scope === 'following'
      ? [
          "Si l'opération s'arrête entre les deux écritures, les occurrences suivantes restent " +
            'supprimées tant que la nouvelle série n’a pas été créée ; « Réessayer » termine ' +
            "l'opération.",
          ...(movedAfterCut ? [MOVED_AFTER_CUT] : []),
        ]
      : []),
    ...(overlaps === undefined ? [] : [overlapsLine(overlaps)]),
  ];
  return lines.join('\n');
}

/** The hours of an event as a detail reads them: « de 14 h à 15 h », « toute la journée du 8 au 10 ». */
function spanOf(values: { start: string; end: string; allDay: boolean }): string {
  if (values.allDay) {
    const last = values.end.slice(0, 10);
    return values.start.slice(0, 10) === last
      ? 'toute la journée'
      : `toute la journée, du ${frenchDay(values.start.slice(0, 10))} au ${frenchDay(last)}`;
  }
  return `de ${frenchTime(values.start)} à ${frenchTime(values.end)}`;
}

/** The hours of an event, told short: « 14 h–15 h », « toute la journée ». */
function shortSpanOf(values: { start: string; end: string; allDay: boolean }): string {
  if (values.allDay) return 'toute la journée';
  return `${frenchTime(values.start)}–${frenchTime(values.end)}`;
}

/**
 * The tool that proposes a change of an event of the owner's Google Calendar. A `write` tool:
 * confirmed, it changes the fields that differ, protected by the version read at the proposal
 * (`If-Match`), then moves the event when the owner chose another calendar — two writes, the
 * change first. For an event that repeats, « following » first shortens the series at the
 * occurrence (its version protects it too), then creates the new series from it, under the
 * identifier of the action: whatever happens, a 412 never means that half the work is done.
 */
export function createCalendarUpdateTool({
  calendar,
  appConnect = false,
}: {
  calendar: WritableCalendarClient;
  /** Google can be connected again from the app: the agenda lost says so (#570). */
  appConnect?: boolean;
}): ToolDefinition<typeof updateParameters> {
  const definition: ToolDefinition<typeof updateParameters> = {
    name: CALENDAR_UPDATE_TOOL_NAME,
    // The address of the event is for the app alone: it carries the calendar's identifier.
    urlForAppOnly: true,
    description:
      "Propose a change of an event of the owner's Google Calendar. Nothing is changed: the " +
      'owner reads it on a card, may edit it, and applies it. Name the event by the calendar ' +
      'reference and the event id an earlier result of calendar_events gave. Give only the ' +
      'fields that change. Times are local, in the time zone calendar_events gave, with no ' +
      'offset. For an event that repeats, name one occurrence (an instance) and leave scope out ' +
      'for this one alone, or give `following` for it and the ones after — never the whole ' +
      'series. The event takes no reminder, no guest and no video call. Never say it is done: ' +
      'the owner confirms it on the card first.',
    parameters: updateParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: SERVER_ARGS_KEY,
      collect: (context, modelArgs) =>
        collectTarget(calendar, context, modelArgs, true, appConnect),
    },
    proposal: async (rawArgs, context) => {
      const { signal } = context;
      const args = rawArgs as UpdateArgs;
      const snapshot = args.google;
      if (snapshot === undefined)
        throw new Error(`No server arguments: ${CALENDAR_UPDATE_TOOL_NAME}`);
      const zone = snapshot.timeZone;
      const { entry, series, scope } = assertTarget(args, snapshot);
      const merged = mergedValues(args, snapshot);
      assertCoherent(
        merged.start,
        merged.end,
        merged.allDay,
        zone,
        `Not proposed: the change of « ${merged.title ?? 'the event'} » does not hold together.`,
        `Le changement de l'événement ne tient pas debout.`,
      );
      const destination =
        args.moveTo === undefined || args.moveTo === entry.ref
          ? undefined
          : byRef({ calendars: snapshot.calendars, timeZone: zone }, args.moveTo);
      if (args.moveTo !== undefined && args.moveTo !== entry.ref) {
        if (!destination?.writable) {
          throw new ProposalRefusal(
            `${UNKNOWN_CALENDAR} The writable calendars: ${writableList({ calendars: snapshot.calendars, timeZone: zone })}.`,
            UNKNOWN_CALENDAR_FOR_OWNER,
          );
        }
        if (series !== undefined) {
          throw new ProposalRefusal(INSTANCE_MOVE, INSTANCE_MOVE_FOR_OWNER);
        }
      }
      // The overlaps follow the event as it will be, never as it stands.
      const found = await overlapsForCard(
        calendar,
        snapshotOfTarget(snapshot),
        merged.start,
        merged.end,
        merged.allDay,
        { calendarId: snapshot.calendarId, eventId: snapshot.eventId, seriesId: series?.id },
        signal,
        appConnect,
      );
      const unread = found.unchecked;
      // The other proposals of the reply count too, as the creation's do.
      const overlaps = withProposalOverlaps(
        found.overlaps,
        proposalOverlaps(
          context.actions.proposedSoFar?.() ?? [],
          context.actionId,
          [{ start: merged.start, end: merged.end }],
          merged.allDay,
          zone,
          found.standing,
        ),
      );
      const unchecked = uncheckedOf(unread);
      const before: CalendarCardBefore = {};
      if (merged.title !== snapshot.before.title) before.title = snapshot.before.title;
      if (merged.start !== snapshot.before.start) before.start = snapshot.before.start;
      if (merged.end !== snapshot.before.end) before.end = snapshot.before.end;
      if (merged.allDay !== snapshot.before.allDay) before.allDay = snapshot.before.allDay;
      if (merged.location !== snapshot.before.location) before.location = snapshot.before.location;
      if (merged.description !== snapshot.before.description) {
        before.description = snapshot.before.description;
      }
      if (destination !== undefined) before.calendar = cardCalendarOf(entry);
      const after = {
        ...(merged.title === undefined ? {} : { title: merged.title }),
        start: merged.start,
        end: merged.end,
        allDay: merged.allDay,
        ...(merged.location === undefined ? {} : { location: merged.location }),
        ...(merged.description === undefined ? {} : { description: merged.description }),
        calendar: cardCalendarOf(destination ?? entry),
      };
      const recurrence = recurrenceText(
        series === undefined
          ? snapshot.before.recurrence
          : withShiftedDay(series.recurrence, series.dayShift ?? 0),
      );
      return {
        title: `Modifier l'événement : ${merged.title ?? '(sans titre)'}`,
        detail: [
          updateDetail(
            merged,
            entry,
            destination,
            snapshot.before,
            recurrence,
            scope,
            series?.movedAfter === true,
            overlaps,
            zone,
            series?.zone ?? zone,
          ),
          ...(unchecked === undefined ? [] : [uncheckedLine(unchecked)]),
        ].join('\n'),
        calendar: {
          operation: 'update',
          event: after,
          ...(Object.keys(before).length === 0 ? {} : { before }),
          ...(recurrence === undefined ? {} : { recurrence }),
          ...(series === undefined ? {} : { scope }),
          ...(overlaps === undefined ? {} : { overlaps }),
          ...(unchecked === undefined ? {} : { uncheckedCalendars: unchecked }),
          writableCalendars: writableCalendarsOf(snapshot),
          timeZone: zone,
        },
      };
    },
    proposedNote: (proposal) => {
      const card = (proposal as { calendar?: CalendarCard }).calendar;
      const overlaps = card?.overlaps;
      return {
        ...(overlaps === undefined
          ? {}
          : {
              untrustedOverlaps:
                `The event would overlap ${String(overlaps.count)} event(s) after the change: ` +
                overlaps.items
                  .map(({ title, start, end }) => `${title} (${start}–${end})`)
                  .join(', ') +
                '. Say it to the owner; it never blocks the change.',
            }),
        ...uncheckedNote(card?.uncheckedCalendars),
      };
    },
    execute: async (args, context): Promise<ToolResult> => {
      const { actionId } = context;
      if (actionId === undefined) return { ok: false, error: NO_ACTION };
      return underExecutionDeadline(context, async (signal) =>
        runUpdate(calendar, args, actionId, signal, appConnect),
      );
    },
  };
  return definition;
}

/** The day of an instant, as the entries of a line carry theirs (`YYYYMMDD`). */
function compactDay(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10).replaceAll('-', '');
}

/** The UTC instant of an entry line, written the way Google reads it (`YYYYMMDDTHHMMSSZ`). */
function compactInstant(instant: number): string {
  return new Date(instant).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
}

/**
 * Whether an entry of an EXDATE or an RDATE line stands before the cut: by day in an all-day
 * series (an entry of a day is of the whole day, whatever the zone the instants are read in),
 * by instant otherwise. An entry that cannot be read is kept, whatever the side.
 */
function beforeCutOf(options: {
  cutInstant: number;
  allDay: boolean;
}): (entry: EntryDate) => boolean {
  if (options.allDay) {
    const cutDay = compactDay(options.cutInstant);
    return ({ day }) => day !== undefined && day < cutDay;
  }
  return ({ instant }) => instant !== undefined && instant < options.cutInstant;
}

/** The same, for the entries the new series takes: the ones from the cut on. */
function fromCutOf(options: {
  cutInstant: number;
  allDay: boolean;
}): (entry: EntryDate) => boolean {
  if (options.allDay) {
    const cutDay = compactDay(options.cutInstant);
    return ({ day }) => day !== undefined && day >= cutDay;
  }
  return ({ instant }) => instant !== undefined && instant >= options.cutInstant;
}

/**
 * The rules of a series, cut just before the occurrence the action acts on: the `RRULE` line
 * loses its `COUNT` and its `UNTIL`, and takes the `UNTIL` that stands just before the hour the
 * rule gave the occurrence; the `EXDATE` lines stay as they are; the `RDATE` entries from the
 * cut on go (they belong to the new series, and would otherwise stand twice).
 */
export function withUntil(
  recurrence: readonly string[],
  options: { cutInstant: number; allDay: boolean; zone: string },
): string[] {
  const until = untilValue(options.cutInstant, options.allDay);
  // In an all-day series, the days are compared, not the instants: an entry of a day is of the
  // whole day, whatever the zone the instants are read in.
  const before = beforeCutOf(options);
  const cut = (rule: string): string => {
    const parts = rule
      .slice('RRULE:'.length)
      .split(';')
      .filter((piece) => piece !== '' && !/^(UNTIL|COUNT)=/i.test(piece));
    return `RRULE:${[...parts, `UNTIL=${until}`].join(';')}`;
  };
  const lines = recurrence.flatMap((line) => {
    if (/^RRULE:/i.test(line)) return [cut(line)];
    if (/^EXDATE/i.test(line)) return [line];
    if (/^RDATE/i.test(line)) {
      const kept = keepEntries(line, options.zone, before);
      return kept === undefined ? [] : [kept];
    }
    return [line];
  });
  return lines.some((line) => /^RRULE:/i.test(line)) ? lines : [...lines, cut('RRULE:')];
}

/**
 * Whether the rule of a series can be carried to another day: a daily rule follows the day of
 * its start, a weekly one names a single day of the week that moves with it; anything else that
 * pins days of the month or several days would not hold.
 */
function movableToAnotherDay(recurrence: readonly string[]): boolean {
  const line = recurrence.find((candidate) => /^RRULE:/i.test(candidate));
  if (line === undefined) return true;
  const parts = line
    .slice('RRULE:'.length)
    .split(';')
    .filter((piece) => piece !== '');
  const freq = parts
    .find((piece) => /^FREQ=/i.test(piece))
    ?.slice(5)
    .toUpperCase();
  const byParts = parts.filter((piece) => /^BY/i.test(piece));
  if (freq === 'DAILY') return byParts.length === 0;
  if (freq === 'WEEKLY') {
    const byday = byParts[0] ?? '';
    return (
      byParts.length === 0 ||
      (byParts.length === 1 && /^BYDAY=/i.test(byday) && /^[A-Z]{2}$/.test(byday.slice(6)))
    );
  }
  return false;
}

/** The days of the week, as the rules name them. */
const WEEK_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/**
 * The rules with the single day of the week a weekly rule names carried by the days the move
 * counts (`TU` carried by one becomes `WE`): the new series repeats on the day its first
 * occurrence stands on. Any other rule comes back as it was.
 */
function withShiftedDay(recurrence: readonly string[], shift: number): string[] {
  if (shift === 0) return [...recurrence];
  return recurrence.map((line) => {
    if (!/^RRULE:/i.test(line)) return line;
    const parts = line
      .slice('RRULE:'.length)
      .split(';')
      .filter((piece) => piece !== '');
    const freq = parts
      .find((piece) => /^FREQ=/i.test(piece))
      ?.slice(5)
      .toUpperCase();
    const byParts = parts.filter((piece) => /^BY/i.test(piece));
    const byday = byParts[0] ?? '';
    if (
      freq !== 'WEEKLY' ||
      byParts.length !== 1 ||
      !/^BYDAY=/i.test(byday) ||
      !/^[A-Z]{2}$/.test(byday.slice(6))
    ) {
      return line;
    }
    const at = WEEK_DAYS.indexOf(byday.slice(6).toUpperCase());
    if (at === -1) return line;
    const moved = WEEK_DAYS[(((at + shift) % 7) + 7) % 7] ?? byday.slice(6);
    const next = parts.map((piece) => (/^BYDAY=/i.test(piece) ? `BYDAY=${moved}` : piece));
    return `RRULE:${next.join(';')}`;
  });
}

/**
 * The rules a new series starts with, from the ones the old series had. The `RRULE` line loses
 * its `COUNT` and its `UNTIL`, and takes its bound alone:
 *
 * - the rule had a `COUNT`: the `UNTIL` is the end of the local day of `lastOriginal`, the
 *   original hour of the last occurrence the proposal froze — a whole day, so that moving the
 *   hour of the occurrence loses none — carried by the days the move counts;
 * - the rule had an `UNTIL`: that one stays;
 * - the rule had neither: nothing, the series stays endless;
 * - the rule had a `COUNT` without a frozen `lastOriginal` (an argument of an older shape): the
 *   end of the day of the occurrence acted on, so that the new series never repeats without end.
 *
 * Never a `COUNT` in the new series, never a `COUNT` beside an `UNTIL`. The `RDATE` entries from
 * the cut on come along as they were, the ones before stay with the old series. The exclusions
 * are computed again, all in the zone of the series: an `EXDATE` entry from the cut on, and an
 * occurrence cancelled from the cut on, stand at the day they held, carried by the days the move
 * counts, at the hour the new series gives its occurrences — so that an exclusion holds whatever
 * the hour or the zone the series had. Each is told once. An entry that cannot be read stays as
 * it was, so that nothing is lost.
 */
export function ruleForNewSeries(
  recurrence: readonly string[],
  options: {
    /** The instant of the hour the rule gave the occurrence the action acts on. */
    cutInstant: number;
    /** The zone the floating entries are read in (the one the series gives its times in). */
    zone: string;
    allDay: boolean;
    /** The original hour of the last occurrence the proposal froze, when the rule had a COUNT. */
    lastOriginal?: string;
    /** The original hours of the occurrences cancelled from the cut on, in the series' zone. */
    cancelled?: readonly string[];
    /** The wall time the new series gives its occurrences (`HH:MM`): what an excluded slot stands at. */
    slotTime?: string;
    /** The days the move carries the series by: the exclusions and the bound follow them. */
    dayShift?: number;
  },
): string[] {
  const shift = options.dayShift ?? 0;
  // The day of the week the rule names moves with the series, so that the rule repeats on the
  // day its first occurrence stands on.
  const source = withShiftedDay(recurrence, shift);
  const line = source.find((candidate) => /^RRULE:/i.test(candidate)) ?? 'RRULE:';
  const parts = line
    .slice('RRULE:'.length)
    .split(';')
    .filter((piece) => piece !== '');
  const hadCount = parts.some((piece) => /^COUNT=/i.test(piece));
  const kept = parts.filter((piece) => !/^(COUNT|UNTIL)=/i.test(piece));
  const originalUntil = parts.find((piece) => /^UNTIL=/i.test(piece));
  const bound =
    hadCount && options.lastOriginal !== undefined
      ? `UNTIL=${endOfDay(shiftedDay(options.lastOriginal, shift), options.allDay, options.zone)}`
      : (originalUntil ??
        (hadCount
          ? `UNTIL=${endOfDayOfInstant(options.cutInstant, options.allDay, options.zone)}`
          : undefined));
  const rebuilt = `RRULE:${bound === undefined ? kept.join(';') : [...kept, bound].join(';')}`;
  // The exclusions the new series holds, each told once: the days for an all-day series, the
  // instants for a timed one, the ones of the rule first, the cancelled ones after them. They
  // are all collected before any line is written, so that the cancelled ones stand in the very
  // line the entries of the rule land in.
  const days = new Set<string>();
  const instants = new Set<string>();
  const from = fromCutOf(options);
  const excludedOf = (
    day: string,
    instant: number | undefined,
    own: string | undefined,
    fromCut: boolean,
  ): void => {
    const entry: EntryDate = {
      day: day.replaceAll('-', ''),
      ...(instant === undefined ? {} : { instant }),
    };
    if (fromCut && !from(entry)) return;
    const moved = shiftedDay(day, shift);
    if (options.allDay) {
      days.add(moved.replaceAll('-', ''));
      return;
    }
    const time = options.slotTime ?? own;
    if (time === undefined) return;
    const at = instantOfStamp(`${moved}T${time}`, options.zone);
    // The hour may not exist (a change of clock): the exclusion keeps the instant it held,
    // rather than letting the occurrence come back.
    instants.add(
      at === undefined
        ? instant === undefined
          ? ''
          : compactInstant(instant)
        : compactInstant(at),
    );
  };
  /** The entries of an EXDATE line that cannot be read, to keep them as they were. */
  const unreadableOf = new Map<string, string[]>();
  for (const candidate of source) {
    if (!/^EXDATE/i.test(candidate)) continue;
    const colon = candidate.indexOf(':');
    const head = colon === -1 ? candidate : candidate.slice(0, colon);
    const zoneOfLine = /TZID=([^;]+)/i.exec(head)?.[1] ?? options.zone;
    const unreadable: string[] = [];
    for (const value of (colon === -1 ? '' : candidate.slice(colon + 1)).split(',')) {
      if (value === '') continue;
      const instant = instantOfEntry(value, zoneOfLine);
      if (instant === undefined) {
        // An entry that cannot be read stays, so that nothing is lost.
        unreadable.push(value);
        continue;
      }
      const own =
        options.slotTime === undefined
          ? (stampOf(new Date(instant).toISOString(), options.zone) ?? '').slice(11, 16)
          : undefined;
      excludedOf(
        `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`,
        instant,
        own === '' ? undefined : own,
        true,
      );
    }
    unreadableOf.set(candidate, unreadable);
  }
  for (const stamp of options.cancelled ?? []) {
    excludedOf(stamp.slice(0, 10), undefined, options.slotTime ?? stamp.slice(11, 16), false);
  }
  const exclusionLine = options.allDay
    ? days.size > 0
      ? `EXDATE;VALUE=DATE:${[...days].join(',')}`
      : undefined
    : instants.size > 0
      ? `EXDATE:${[...instants].filter((value) => value !== '').join(',')}`
      : undefined;
  const lines: string[] = [];
  let exclusionsTold = false;
  for (const candidate of source) {
    if (/^RRULE:/i.test(candidate)) {
      lines.push(rebuilt);
      continue;
    }
    if (/^EXDATE/i.test(candidate)) {
      const kept = unreadableOf.get(candidate) ?? [];
      if (kept.length > 0) {
        const colon = candidate.indexOf(':');
        lines.push(`${colon === -1 ? candidate : candidate.slice(0, colon)}:${kept.join(',')}`);
      }
      if (!exclusionsTold) {
        exclusionsTold = true;
        if (exclusionLine !== undefined) lines.push(exclusionLine);
      }
      continue;
    }
    if (/^RDATE/i.test(candidate)) {
      const filtered = keepEntries(candidate, options.zone, from);
      if (filtered !== undefined) lines.push(filtered);
      continue;
    }
    lines.push(candidate);
  }
  if (!exclusionsTold && exclusionLine !== undefined) lines.push(exclusionLine);
  return lines.some((candidate) => /^RRULE:/i.test(candidate)) ? lines : [rebuilt, ...lines];
}

/** The stamp carried by a number of days: its day alone moves, the hour it held stays. */
function shiftedDay(stamp: string, days: number): string {
  if (days === 0) return stamp;
  const moved = new Date(Date.parse(`${stamp.slice(0, 10)}T12:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return `${moved}${stamp.slice(10)}`;
}

/** The days from one day to another, `to` after `from` (negative when it stands before). */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

/** The UNTIL that ends the local day of a stamp: 23:59:59 in UTC for a timed series, the day itself for an all-day one (a date needs no instant, whatever the zone). */
function endOfDay(stamp: string, allDay: boolean, zone: string): string {
  if (allDay) return stamp.slice(0, 10).replaceAll('-', '');
  return endOfDayOfInstant(
    instantOfStamp(`${stamp.slice(0, 10)}T23:59`, zone) ?? Number.NaN,
    allDay,
    zone,
  );
}

/** The same, from an instant: the end of its local day, or the day itself for an all-day one. */
function endOfDayOfInstant(instant: number, allDay: boolean, zone: string): string {
  if (allDay || Number.isNaN(instant)) {
    return new Date(instant).toISOString().slice(0, 10).replaceAll('-', '');
  }
  const day = (stampOf(new Date(instant).toISOString(), zone) ?? '').slice(0, 10);
  const end = instantOfStamp(`${day}T23:59`, zone) ?? instant;
  return new Date(end + 59_000).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
}

/** What an entry of an EXDATE or an RDATE line stands for: its instant, and its day alone. */
interface EntryDate {
  instant?: number;
  day?: string;
}

/**
 * The EXDATE or RDATE line with only the entries the predicate keeps: the same line when
 * nothing goes, `undefined` when every entry goes. An entry that cannot be read stays, so that
 * nothing is lost.
 */
function keepEntries(
  line: string,
  zone: string,
  keep: (entry: EntryDate) => boolean,
): string | undefined {
  const colon = line.indexOf(':');
  if (colon === -1) return line;
  const zoneOfLine = /TZID=([^;]+)/i.exec(line.slice(0, colon))?.[1] ?? zone;
  const kept = line
    .slice(colon + 1)
    .split(',')
    .filter((value) => {
      if (value === '') return false;
      const instant = instantOfEntry(value, zoneOfLine);
      // An entry that cannot be read stays, so that nothing is lost.
      if (instant === undefined) return true;
      return keep({ instant, day: value.slice(0, 8) });
    });
  return kept.length === 0 ? undefined : `${line.slice(0, colon)}:${kept.join(',')}`;
}

/** The instant an entry of an EXDATE or an RDATE stands for: `20270105`, `20270105T140000Z`… */
function instantOfEntry(value: string, zone: string): number | undefined {
  const day = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  if (!value.includes('T')) {
    const instant = Date.parse(`${day}T00:00:00Z`);
    return Number.isNaN(instant) ? undefined : instant;
  }
  const wall = `${day}T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15) || '00'}`;
  const instant = value.endsWith('Z')
    ? Date.parse(`${wall}Z`)
    : instantOfStamp(wall.slice(0, 16), zone);
  return instant === undefined || Number.isNaN(instant) ? undefined : instant;
}

/** The UNTIL of a rule, as Google reads it: a UTC instant, or a date for an all-day series. */
export function untilValue(instant: number, allDay: boolean): string {
  if (allDay) {
    const day = new Date(instant).toISOString().slice(0, 10);
    const [year, month, date] = day.split('-').map(Number);
    return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) - 1))
      .toISOString()
      .slice(0, 10)
      .replaceAll('-', '');
  }
  const at = new Date(instant - 1_000).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  return at;
}

/** The series shortened before the occurrence, the failures of Google turned into the reasons. */
async function shortenSeries(
  calendar: WritableCalendarClient,
  snapshot: TargetServerArgs,
  series: NonNullable<TargetServerArgs['series']>,
  signal: AbortSignal,
  appConnect: boolean,
): Promise<ToolResult | undefined> {
  try {
    return await shortenSeriesWork(calendar, snapshot, series, signal, appConnect);
  } catch (error) {
    if (error instanceof GoogleError) return writeFailureOf(error, signal, appConnect);
    throw error;
  }
}

/** The work of the shortening, the failures of Google apart: `shortenSeries` turns them out. */
async function shortenSeriesWork(
  calendar: WritableCalendarClient,
  snapshot: TargetServerArgs,
  series: NonNullable<TargetServerArgs['series']>,
  signal: AbortSignal,
  appConnect: boolean,
): Promise<ToolResult | undefined> {
  // The cut is set just before the occurrence, at the hour the rule gave it, in the zone the
  // series itself gives its wall times in.
  const seriesZone = series.zone ?? snapshot.timeZone;
  const cutInstant = instantOfStamp(
    series.cut ?? snapshot.before.originalStart ?? snapshot.before.start,
    seriesZone,
  );
  if (cutInstant === undefined) {
    return { ok: false, error: UNREADABLE_CUT };
  }
  const read = await calendar.getEvent(snapshot.calendarId, series.id, signal);
  if (read === undefined) return failureOfKind('gone');
  if (await seriesCut(calendar, snapshot.calendarId, series.id, cutInstant, signal)) {
    return undefined;
  }
  try {
    await calendar.patchEvent(
      snapshot.calendarId,
      series.id,
      {
        recurrence: withUntil(read.recurrence ?? series.recurrence, {
          cutInstant,
          allDay: snapshot.before.allDay,
          zone: seriesZone,
        }),
      },
      { ifMatch: series.etag },
      signal,
    );
    return undefined;
  } catch (error) {
    if (error instanceof GoogleError && error.status === 412) {
      // The answer of a first attempt may have been lost: read the series back, and the cut
      // tells whether the earlier attempt went through before anything else is said.
      const reread = await calendar.getEvent(snapshot.calendarId, series.id, signal);
      if (reread === undefined) return failureOfKind('gone');
      if (!(await seriesCut(calendar, snapshot.calendarId, series.id, cutInstant, signal))) {
        return failureOfKind('changed');
      }
      return undefined;
    }
    if (error instanceof GoogleError && (error.status === 404 || error.status === 410)) {
      return failureOfKind('gone');
    }
    return writeFailureOf(error, signal, appConnect);
  }
}

/** Whether the series is already cut where the action wants it: an earlier attempt did it. */
async function seriesCut(
  calendar: WritableCalendarClient,
  calendarId: string,
  seriesId: string,
  fromInstant: number,
  signal: AbortSignal,
): Promise<boolean> {
  const { events } = await calendar.instances(
    calendarId,
    seriesId,
    // The first page holds the earliest occurrence the window opens on: enough to know whether
    // the series still brings one, and no read beyond it.
    { timeMin: new Date(fromInstant).toISOString(), firstPageOnly: true },
    signal,
  );
  return events.every(({ status }) => status === 'cancelled');
}

/**
 * The failure of a work that started after the cut: part of what the action does is already in
 * place (the old series is shortened), which the card says, and the retry only has to finish.
 */
function halfDoneOf(result: ToolResult): ToolResult {
  return result.ok ? result : { ...result, halfDone: true };
}

/**
 * Carries « following » out: the old series is shortened just before the occurrence, its own
 * version protecting it, then the new series is created from the occurrence, under the
 * identifier of the action. A 412 therefore only ever stands for a change made elsewhere, while
 * nothing was written; an attempt cut short between the two writes is retried whole. Whatever
 * fails after the cut says the action is half done (`halfDone`).
 */
async function followSeries(
  calendar: WritableCalendarClient,
  snapshot: TargetServerArgs,
  series: NonNullable<TargetServerArgs['series']>,
  merged: ReturnType<typeof mergedValues>,
  actionId: string,
  signal: AbortSignal,
  appConnect: boolean,
): Promise<ToolResult> {
  const cut = await shortenSeries(calendar, snapshot, series, signal, appConnect);
  if (cut !== undefined) return cut;
  try {
    return await followSeriesWork(calendar, snapshot, series, merged, actionId, signal, appConnect);
  } catch (error) {
    if (error instanceof GoogleError) return halfDoneOf(writeFailureOf(error, signal, appConnect));
    throw error;
  }
}

/** The work after the cut, the failures of Google apart: `followSeries` marks them half done. */
async function followSeriesWork(
  calendar: WritableCalendarClient,
  snapshot: TargetServerArgs,
  series: NonNullable<TargetServerArgs['series']>,
  merged: ReturnType<typeof mergedValues>,
  actionId: string,
  signal: AbortSignal,
  appConnect: boolean,
): Promise<ToolResult> {
  const zone = snapshot.timeZone;
  const seriesZone = series.zone ?? zone;
  const given = series.cut ?? snapshot.before.originalStart ?? snapshot.before.start;
  const cutInstant = instantOfStamp(given, seriesZone);
  if (cutInstant === undefined) return halfDoneOf({ ok: false, error: UNREADABLE_CUT });
  // The new series stands in the zone the series itself gives its times in: the wall times the
  // card holds are the ones of the zone of the card, carried over, so that the rule expands at
  // the hour the owner chose, whatever the zone each lives in. A whole day is kept on its
  // dates: the instant a zone east of UTC would read it at would carry it to the day after.
  const startInstant = merged.allDay ? undefined : instantOfStamp(merged.start, zone);
  const endInstant = merged.allDay ? undefined : instantOfStamp(merged.end, zone);
  const start =
    startInstant === undefined
      ? merged.start
      : (stampOf(new Date(startInstant).toISOString(), seriesZone) ?? merged.start);
  const end =
    endInstant === undefined
      ? merged.end
      : (stampOf(new Date(endInstant).toISOString(), seriesZone) ?? merged.end);
  // The days the move counts: decided at the proposal, frozen with the rest, never computed
  // again — the run repeats the very decision the card showed.
  const dayShift = series.dayShift ?? 0;
  // The new series: the values the action asks for, the rules the series had — bound by what
  // the proposal froze — and the identifier of the action, so that a second attempt finds it
  // instead of creating it twice.
  const id = eventIdForAction(actionId);
  try {
    const created = await calendar.insertEvent(
      snapshot.calendarId,
      {
        id,
        ...(merged.title === undefined ? {} : { summary: merged.title }),
        start: merged.allDay
          ? { date: merged.start }
          : { dateTime: `${start}:00`, timeZone: seriesZone },
        end: merged.allDay
          ? { date: dayAfter(merged.end) }
          : { dateTime: `${end}:00`, timeZone: seriesZone },
        ...(merged.location === undefined ? {} : { location: merged.location }),
        ...(merged.description === undefined ? {} : { description: merged.description }),
        recurrence: ruleForNewSeries(series.recurrence, {
          cutInstant,
          zone: seriesZone,
          allDay: snapshot.before.allDay,
          ...(series.lastOriginal === undefined ? {} : { lastOriginal: series.lastOriginal }),
          ...(series.cancelledAfter === undefined ? {} : { cancelled: series.cancelledAfter }),
          ...(merged.allDay ? {} : { slotTime: start.slice(11, 16) }),
          dayShift,
        }),
      },
      signal,
    );
    return doneUpdate(created);
  } catch (error) {
    if (error instanceof GoogleError && error.status === 409) {
      // The new series of an earlier attempt is there: answer with it, whatever reading it back
      // then says — `followSeries` marks the failure half done.
      return doneUpdate(await calendar.getEvent(snapshot.calendarId, id, signal));
    }
    return halfDoneOf(writeFailureOf(error, signal, appConnect));
  }
}

/** The result of a change done: its label, and the link of the event as it now stands. */
function doneUpdate(written: CalendarEvent | undefined): ToolResult {
  const url = resultLink(written?.htmlLink);
  return {
    ok: true,
    value: { label: 'Événement modifié', ...(url === undefined ? {} : { url }) },
  };
}

/** The change refused: the event changed elsewhere, or is no longer there. */
function failureOfKind(kind: 'changed' | 'gone'): ToolResult {
  return {
    ok: false,
    error: kind === 'changed' ? CHANGED_ELSEWHERE : GONE,
    failure: kind,
  };
}

/** The values the event must hold once the change went through, for the checks of a retry. */
function requestedOf(merged: ReturnType<typeof mergedValues>): {
  title: string | undefined;
  start: string;
  end: string;
  allDay: boolean;
  location: string | undefined;
  description: string | undefined;
} {
  return {
    title: merged.title,
    start: merged.start,
    end: merged.end,
    allDay: merged.allDay,
    location: merged.location,
    description: merged.description,
  };
}

/**
 * Carries a confirmed change out: the fields that differ first, under the version read at the
 * proposal, then the move to the calendar the owner chose. Every refusal of Google is turned
 * into the reason the card shows; a 412 is read back before it says `changed`, for the answer of
 * an earlier attempt may have been lost.
 */
async function runUpdate(
  calendar: WritableCalendarClient,
  args: UpdateArgs,
  actionId: string,
  signal: AbortSignal,
  appConnect: boolean,
): Promise<ToolResult> {
  try {
    return await runUpdateWork(calendar, args, actionId, signal, appConnect);
  } catch (error) {
    if (error instanceof GoogleError) return writeFailureOf(error, signal, appConnect);
    throw error;
  }
}

/** The work of the change, the failures of Google apart: `runUpdate` turns them out. */
async function runUpdateWork(
  calendar: WritableCalendarClient,
  args: UpdateArgs,
  actionId: string,
  signal: AbortSignal,
  appConnect: boolean,
): Promise<ToolResult> {
  const snapshot = args.google;
  if (snapshot === undefined) return { ok: false, error: NO_ACTION };
  const entry = targetOf(snapshot);
  if (!entry?.writable) {
    return { ok: false, error: 'The calendar of the action is unknown.' };
  }
  const zone = snapshot.timeZone;
  const destination =
    args.moveTo === undefined || args.moveTo === entry.ref
      ? undefined
      : byRef(snapshotOfTarget(snapshot), args.moveTo);
  if (args.moveTo !== undefined && args.moveTo !== entry.ref && !destination?.writable) {
    return { ok: false, error: 'The calendar of the action is unknown.' };
  }
  const merged = mergedValues(args, snapshot);
  const requested = requestedOf(merged);
  const patch = patchOf(args, snapshot, zone);
  const scope = args.scope ?? 'one';
  const series = snapshot.series;

  // An event that repeats, « following »: the series first, then the new one from the occurrence.
  if (scope === 'following' && series !== undefined) {
    return followSeries(calendar, snapshot, series, merged, actionId, signal, appConnect);
  }

  // An earlier attempt may have moved the event already: look in the destination first.
  if (destination !== undefined) {
    const moved = await calendar.getEvent(destination.id, snapshot.eventId, signal);
    if (moved !== undefined && matches(moved, requested, zone)) return doneUpdate(moved);
  }

  let current: CalendarEvent | undefined;
  if (Object.keys(patch).length > 0) {
    try {
      current = await calendar.patchEvent(
        snapshot.calendarId,
        snapshot.eventId,
        patch,
        { ifMatch: snapshot.etag },
        signal,
      );
    } catch (error) {
      if (error instanceof GoogleError && error.status === 412) {
        // The answer of a first attempt may have been lost: read the event back before saying
        // that it changed elsewhere. Nothing the action writes may have happened yet.
        current = await calendar.getEvent(snapshot.calendarId, snapshot.eventId, signal);
        if (current === undefined) return failureOfKind('gone');
        if (!matches(current, requested, zone)) return failureOfKind('changed');
      } else if (error instanceof GoogleError && (error.status === 404 || error.status === 410)) {
        return failureOfKind('gone');
      } else {
        return writeFailureOf(error, signal, appConnect);
      }
    }
  } else {
    // Nothing to change: the move alone. The event must still be the one the card was built for.
    current = await calendar.getEvent(snapshot.calendarId, snapshot.eventId, signal);
    if (current === undefined) {
      // Not in the calendar it was proposed in: an earlier attempt may have moved it.
      if (destination !== undefined) {
        const moved = await calendar.getEvent(destination.id, snapshot.eventId, signal);
        if (moved !== undefined && matches(moved, requested, zone)) return doneUpdate(moved);
      }
      return failureOfKind('gone');
    }
    if (current.etag !== snapshot.etag) return failureOfKind('changed');
  }

  if (destination === undefined) return doneUpdate(current);
  try {
    const moved = await calendar.moveEvent(
      snapshot.calendarId,
      snapshot.eventId,
      destination.id,
      { ifMatch: current.etag },
      signal,
    );
    return doneUpdate(moved);
  } catch (error) {
    if (error instanceof GoogleError && error.status === 412) {
      // The change went through; the move alone was refused because the event changed elsewhere
      // after it. « Revoir » would reopen an action half done, which #241 forbids: the failure is
      // definitive, without a reason the card may reopen on.
      return { ok: false, error: CHANGED_AFTER_CHANGE };
    }
    if (error instanceof GoogleError && (error.status === 404 || error.status === 410)) {
      // Not in the calendar it was proposed in: an earlier attempt may have moved it.
      const moved = await calendar.getEvent(destination.id, snapshot.eventId, signal);
      if (moved !== undefined && matches(moved, requested, zone)) return doneUpdate(moved);
      return failureOfKind('gone');
    }
    return writeFailureOf(error, signal, appConnect);
  }
}

/** The card title and the detail of a deletion, as the owner reads them. */
function deleteDetail(
  before: TargetServerArgs['before'],
  entry: SnapshotEntry,
  recurrence: string | undefined,
  scope: 'one' | 'following',
): string {
  const last = before.end.slice(0, 10);
  const day =
    before.allDay && before.start.slice(0, 10) !== last
      ? `du ${frenchDay(before.start.slice(0, 10))} au ${frenchDay(last)}`
      : `le ${frenchDay(before.start.slice(0, 10))}`;
  const when = before.allDay
    ? 'toute la journée'
    : `de ${frenchTime(before.start)} à ${frenchTime(before.end)}`;
  const lines = [
    `Supprimer « ${before.title ?? '(sans titre)'} » ${day}, ${when}${
      before.location === undefined ? '' : `, à ${before.location}`
    } (agenda ${entry.name}).`,
    ...(before.description === undefined ? [] : [`Description : ${before.description}`]),
    ...(recurrence === undefined
      ? []
      : [
          `Se répète : ${recurrence}. L'action porte sur ${
            scope === 'one' ? 'cette occurrence seule' : 'cette occurrence et toutes les suivantes'
          }.`,
        ]),
  ];
  return lines.join('\n');
}

/**
 * The tool that proposes a deletion of an event of the owner's Google Calendar. A `write` tool:
 * confirmed, it deletes it, protected by the version read at the proposal (`If-Match`). For an
 * event that repeats, « following » shortens the series at the occurrence, so that the ones
 * before it stay; never the whole series.
 */
export function createCalendarDeleteTool({
  calendar,
  appConnect = false,
}: {
  calendar: WritableCalendarClient;
  /** Google can be connected again from the app: the agenda lost says so (#570). */
  appConnect?: boolean;
}): ToolDefinition<typeof deleteParameters> {
  const definition: ToolDefinition<typeof deleteParameters> = {
    name: CALENDAR_DELETE_TOOL_NAME,
    // The address of the event is for the app alone: it carries the calendar's identifier.
    urlForAppOnly: true,
    description:
      "Propose to delete an event of the owner's Google Calendar. Nothing is deleted: the owner " +
      'reads it on a card, and deletes it (there is nothing to edit on a deletion). Name the ' +
      'event by the calendar reference and the event id an earlier result of calendar_events ' +
      'gave. For an event that repeats, name one occurrence and leave scope out for this one ' +
      'alone, or give `following` for it and the ones after it — never the whole series. Never ' +
      'say it is done: the owner confirms it on the card first.',
    parameters: deleteParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: SERVER_ARGS_KEY,
      collect: (context, modelArgs) =>
        collectTarget(calendar, context, modelArgs, false, appConnect),
    },
    proposal: (rawArgs) => {
      const args = rawArgs as DeleteArgs;
      const snapshot = args.google;
      if (snapshot === undefined)
        throw new Error(`No server arguments: ${CALENDAR_DELETE_TOOL_NAME}`);
      const { entry, series, scope } = assertTarget(args, snapshot);
      const { before } = snapshot;
      const title = before.title ?? '(sans titre)';
      const recurrence = recurrenceText(
        series === undefined ? before.recurrence : series.recurrence,
      );
      return {
        title: `Supprimer « ${title} » ?`,
        detail: deleteDetail(before, entry, recurrence, scope),
        calendar: {
          operation: 'delete',
          event: {
            ...(before.title === undefined ? {} : { title: before.title }),
            start: before.start,
            end: before.end,
            allDay: before.allDay,
            ...(before.location === undefined ? {} : { location: before.location }),
            ...(before.description === undefined ? {} : { description: before.description }),
            calendar: cardCalendarOf(entry),
          },
          ...(recurrence === undefined ? {} : { recurrence }),
          ...(series === undefined ? {} : { scope }),
          timeZone: snapshot.timeZone,
        },
      };
    },
    execute: async (args, context): Promise<ToolResult> => {
      const { actionId } = context;
      if (actionId === undefined) return { ok: false, error: NO_ACTION };
      return underExecutionDeadline(context, async (signal) =>
        runDelete(calendar, args, signal, appConnect),
      );
    },
  };
  return definition;
}

/** Carries a confirmed deletion out, with the same care for the reasons as a change. */
async function runDelete(
  calendar: WritableCalendarClient,
  args: DeleteArgs,
  signal: AbortSignal,
  appConnect: boolean,
): Promise<ToolResult> {
  const snapshot = args.google;
  if (snapshot === undefined) return { ok: false, error: NO_ACTION };
  const entry = targetOf(snapshot);
  if (!entry?.writable) {
    return { ok: false, error: 'The calendar of the action is unknown.' };
  }
  const scope = args.scope ?? 'one';
  const series = snapshot.series;
  const done = (): ToolResult => ({ ok: true, value: { label: 'Événement supprimé' } });

  // An event that repeats, « following »: the series is shortened, the occurrences before stay.
  // The shortening is the same as for a change: the cut follows the hour the rule gave the
  // occurrence, and an attempt cut short is finished by the next one.
  if (scope === 'following' && series !== undefined) {
    const shortened = await shortenSeries(calendar, snapshot, series, signal, appConnect);
    if (shortened === undefined) return done();
    // The series is no longer there, whatever brought it there: its occurrences are gone with
    // it, which is what was asked.
    if (!shortened.ok && shortened.failure === 'gone') return done();
    return shortened;
  }

  try {
    await calendar.deleteEvent(
      snapshot.calendarId,
      snapshot.eventId,
      { ifMatch: snapshot.etag },
      signal,
    );
    return done();
  } catch (error) {
    // Gone, whatever brought it there: an earlier attempt whose answer was lost, or someone
    // else. Either way the event is no longer in the calendar, which is what was asked.
    if (error instanceof GoogleError && (error.status === 404 || error.status === 410)) {
      return done();
    }
    if (error instanceof GoogleError && error.status === 412) return failureOfKind('changed');
    return writeFailureOf(error, signal, appConnect);
  }
}
