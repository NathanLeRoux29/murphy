import { z, ZodObject } from 'zod';

import type { CalendarClient, WritableCalendarClient } from '../google/calendar.js';
import { GoogleError } from '../google/http.js';
import { oneAfterAnother } from '../turns.js';
import {
  CALENDAR_WRITE_DISCONNECTED,
  CALENDAR_WRITE_DISCONNECTED_FOR_OWNER,
  CALENDAR_WRITE_UNAVAILABLE,
  CALENDAR_WRITE_UNAVAILABLE_FOR_OWNER,
  eventIdForAction,
} from './calendarCard.js';
import { ProposalGone, ProposalRefusal, ProposalUnavailable } from './proposeAction.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';

/*
 * The events of the agenda tied to the sessions of the training (#337). A creation may name the
 * session it is the event of (`trainingSessionId`): the server checks it at every card — the
 * session is there, still planned, without any event standing, on the day the event starts, its
 * event not already proposed by a card of any conversation — and again before creating, the
 * creations of one session one after the other; once created, the event's id (the action's own,
 * `eventIdForAction`) is written on the session. A change whose
 * event is gone (404, 410) and a deletion done untie whatever session held the event: the link
 * follows the agenda, whichever card the owner confirmed. The tools of the agenda stay as they
 * are; these wrap them.
 */

/** The argument a creation names its session by. */
const SESSION_KEY = 'trainingSessionId';

const sessionIdSchema = z
  .uuid()
  .optional()
  .describe(
    'Only for the event of a session of the training: the id of the session, as training_read ' +
      'gave it. The event starts on the day of the session; the server checks it and ties the ' +
      'event to the session.',
  );

// For the model, which tells the owner, and for the owner: fixed, without anything the owner wrote.
const NO_SESSION =
  'Not proposed: no session of that id. Read the week with training_read, and use the id it gives.';
const NO_SESSION_FOR_OWNER = 'Séance introuvable.';
const NOT_PLANNED =
  'Not proposed: the session is no longer planned (done, skipped, or of a program no longer ' +
  'active): it takes no event.';
const NOT_PLANNED_FOR_OWNER = "Cette séance n'est plus prévue : elle ne prend pas d'événement.";
const OTHER_DAY =
  'Not proposed: the event of a session starts on the day of the session (its day in ' +
  'training_read).';
const OTHER_DAY_FOR_OWNER = "L'événement d'une séance commence le jour de la séance.";
const HAS_EVENT =
  'Not proposed: the session already has its event in the calendar (calendarEventId in ' +
  'training_read). Change that one with calendar_update_event; never create a second one.';
const HAS_EVENT_FOR_OWNER = 'Cette séance a déjà son événement dans l’agenda.';
const ALREADY_PROPOSED =
  'Not proposed: a card already proposes the event of this session, in this conversation or ' +
  "another one. Wait for the owner's answer on it.";
const ALREADY_PROPOSED_FOR_OWNER = 'Un événement de cette séance est déjà proposé.';
const SESSION_GONE = 'Not done: the session of the event is no longer there. Nothing was created.';
const SESSION_HAS_EVENT =
  'Not done: the session got its event elsewhere since the card. Nothing was created.';
const SESSION_CHANGED =
  "Not done: La séance a changé depuis la carte (déplacée, reportée, sautée ou d'un programme " +
  "qui n'est plus en cours) : l'événement n'est pas créé. Nothing was created.";
const REPEATS =
  'Not proposed: the event of a session never repeats, a session happening once. Leave repeat ' +
  'out, one event a session.';
const REPEATS_FOR_OWNER = "L'événement d'une séance ne se répète pas.";

/** What the arguments of a creation say of its session and its calendars. */
interface CreationArgs {
  trainingSessionId?: string;
  start: string;
  repeat?: unknown;
  google?: { calendars: { id: string; writable: boolean }[] };
}

/** The calendars Murphy writes to, by their Google id, as the card froze them. */
function writableIds(args: CreationArgs): string[] {
  return (args.google?.calendars ?? []).filter(({ writable }) => writable).map(({ id }) => id);
}

/** Whether an event of that id still stands in one of the calendars (not cancelled). */
async function eventStands(
  calendar: Pick<WritableCalendarClient, 'getEvent'>,
  calendarIds: readonly string[],
  eventId: string,
  signal: AbortSignal,
): Promise<boolean> {
  for (const calendarId of calendarIds) {
    const event = await calendar.getEvent(calendarId, eventId, signal);
    if (event !== undefined && event.status !== 'cancelled') return true;
  }
  return false;
}

/**
 * Whether another card, still to answer or under way, proposes its event: in any conversation,
 * the session being one for all of them.
 */
function proposedElsewhere(context: ToolContext, toolName: string, sessionId: string): boolean {
  const { db, actionId } = context;
  return db.actions
    .openOf(toolName)
    .some((action) => action.id !== actionId && action.args[SESSION_KEY] === sessionId);
}

/**
 * The creations of the event of a session, one after the other, by session: two cards confirmed
 * at once (a card failed, confirmed again, and another one proposed meanwhile) each check the
 * session once the other one is over, and the second finds the event of the first, never
 * creating one more.
 */
const creatingFor = oneAfterAnother();

/** Whether the session is still planned, in the program still active. */
function stillPlanned(
  { db }: ToolContext,
  session: { status: string; programId: string },
): boolean {
  return (
    session.status === 'planned' && db.training.getProgram(session.programId)?.status === 'active'
  );
}

/** The checks of a card naming a session; a refusal throws, for the model and the owner. */
async function requireSessionFree(
  calendar: CalendarClient & Pick<WritableCalendarClient, 'getEvent'>,
  toolName: string,
  args: CreationArgs,
  context: ToolContext,
  sessionId: string,
): Promise<void> {
  const { db } = context;
  if (args.repeat != null) throw new ProposalRefusal(REPEATS, REPEATS_FOR_OWNER);
  const session = db.training.getSession(sessionId);
  if (session === undefined) throw new ProposalGone(NO_SESSION, NO_SESSION_FOR_OWNER);
  if (!stillPlanned(context, session)) {
    throw new ProposalRefusal(NOT_PLANNED, NOT_PLANNED_FOR_OWNER);
  }
  if (args.start.slice(0, 10) !== session.day) {
    throw new ProposalRefusal(OTHER_DAY, OTHER_DAY_FOR_OWNER);
  }
  if (proposedElsewhere(context, toolName, sessionId)) {
    throw new ProposalRefusal(ALREADY_PROPOSED, ALREADY_PROPOSED_FOR_OWNER);
  }
  const linked = session.calendarEventId;
  if (
    linked === null ||
    (context.actionId !== undefined && linked === eventIdForAction(context.actionId))
  ) {
    return;
  }
  // Tied to an event: refused while it stands; one deleted by hand no longer counts.
  let stands: boolean;
  try {
    stands = await eventStands(calendar, writableIds(args), linked, context.signal);
  } catch (error) {
    if (error instanceof GoogleError && error.reason === 'disconnected') {
      throw new ProposalUnavailable(
        CALENDAR_WRITE_DISCONNECTED,
        CALENDAR_WRITE_DISCONNECTED_FOR_OWNER,
      );
    }
    if (error instanceof GoogleError) {
      throw new ProposalUnavailable(
        CALENDAR_WRITE_UNAVAILABLE,
        CALENDAR_WRITE_UNAVAILABLE_FOR_OWNER,
      );
    }
    throw error;
  }
  if (stands) throw new ProposalRefusal(HAS_EVENT, HAS_EVENT_FOR_OWNER);
}

/**
 * The creation of an event that may name its session (`trainingSessionId`): checked at every
 * card, and before creating; once created, the event is tied to the session. Without a session,
 * the creation is the tool's own.
 */
export function withSessionCreation(
  definition: ToolDefinition,
  calendar: WritableCalendarClient,
): ToolDefinition {
  return {
    ...definition,
    parameters: (definition.parameters as ZodObject).extend({ [SESSION_KEY]: sessionIdSchema }),
    proposal: async (rawArgs, context) => {
      const args = rawArgs as CreationArgs;
      if (args.trainingSessionId !== undefined) {
        await requireSessionFree(calendar, definition.name, args, context, args.trainingSessionId);
      }
      if (definition.proposal === undefined) throw new Error(`No proposal: ${definition.name}`);
      return definition.proposal(rawArgs, context);
    },
    execute: async (rawArgs, context): Promise<ToolResult> => {
      const args = rawArgs as CreationArgs;
      const sessionId = args.trainingSessionId;
      const { actionId, db } = context;
      if (sessionId === undefined || actionId === undefined) {
        return definition.execute(rawArgs, context);
      }
      return creatingFor(sessionId, async (): Promise<ToolResult> => {
        const session = db.training.getSession(sessionId);
        if (session === undefined) return { ok: false, error: SESSION_GONE, failure: 'gone' };
        // Moved, postponed or skipped since the card (another card confirmed meanwhile): the
        // event would stand on the old day, tied to a session no longer there.
        if (!stillPlanned(context, session) || args.start.slice(0, 10) !== session.day) {
          return { ok: false, error: SESSION_CHANGED, failure: 'changed' };
        }
        const own = eventIdForAction(actionId);
        const linked = session.calendarEventId;
        if (
          linked !== null &&
          linked !== own &&
          (await eventStands(calendar, writableIds(args), linked, context.signal))
        ) {
          return { ok: false, error: SESSION_HAS_EVENT, failure: 'changed' };
        }
        const result = await definition.execute(rawArgs, context);
        if (result.ok) db.training.linkCalendarEvent(sessionId, own);
        return result;
      });
    },
  };
}

/**
 * A change or a deletion of an event, which unties the sessions it was the event of once it is
 * no longer in the agenda: a deletion done (gone already counts), a change that found it gone.
 */
export function withSessionUnlinking(
  definition: ToolDefinition,
  kind: 'update' | 'delete',
): ToolDefinition {
  return {
    ...definition,
    execute: async (rawArgs, context): Promise<ToolResult> => {
      const result = await definition.execute(rawArgs, context);
      const gone = kind === 'delete' ? result.ok : !result.ok && result.failure === 'gone';
      if (gone) context.db.training.unlinkCalendarEvent((rawArgs as { eventId: string }).eventId);
      return result;
    },
  };
}
