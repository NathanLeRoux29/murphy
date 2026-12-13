import {
  MAX_RUNNING_TIMERS,
  listNameKey,
  cleanListText,
  reminderTextSchema,
  type Timer,
} from '@murphy/shared';
import { z } from 'zod';

import { ReminderError } from '../db/reminders.js';
import { neutralized } from '../llm/history.js';
import { shortened } from '../text.js';
import { absentIfBlank } from './blankArgument.js';
import { LABEL_PART_LENGTH } from './labels.js';
import type { ToolContext, ToolDefinition, ToolLabels, ToolWording } from './registry.js';
import type { TimerModelResult } from './timerModelResult.js';

/** The tool's name, as the model calls it. */
export const TIMERS_TOOL_NAME = 'timers';

// For the model, which tells the owner: fixed, without any label of the timers.
export const TIMER_DURATION_INVALID =
  'A timer runs from one second to twenty-four hours: none was started.';
export const TIMERS_FULL =
  `The owner has ${String(MAX_RUNNING_TIMERS)} timers running, all this server holds: none was ` +
  'started. Tell the owner they may stop one first.';
export const TIMER_NOT_FOUND =
  'No running timer of that id: nothing was stopped. Read the timers with action list, and name ' +
  'one of the ids it gives.';
export const TIMER_LABEL_UNKNOWN =
  'No running timer of that label: nothing was stopped. Read the timers with action list, and ' +
  'name the one to stop by the id it gives, or by its exact label.';
export const TIMER_AMBIGUOUS =
  'Several running timers carry that label: nothing was stopped. Read the timers with action ' +
  'list, and name the one to stop by the id it gives.';
export const TIMER_CLOSED = 'That timer is already over or stopped: nothing was done.';
const NAMED_TWICE =
  'Name the timer one way: by its id or by its label, not both: nothing was done.';

/** What the model asks, once checked: each action with what it needs. */
type TimersAction = z.output<typeof timersParameters>;

/** A timer launched, as the model reads it: what `launched` carries. */
type ModelTimerLaunched = Extract<TimerModelResult, { action: 'launched' }>['timer'];
/** A timer stopped, as the model reads it: what `cancelled` carries. */
type ModelTimerStopped = Extract<TimerModelResult, { action: 'cancelled' }>['timer'];

/** A refusal of the tool: the model gets the message and tells the owner. */
function refusal(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

/** Why the timers refused, for the model: what to do next, never a label of a timer. */
function refusalOf(error: ReminderError): { ok: false; error: string } {
  switch (error.reason) {
    case 'invalid':
    case 'invalid_zone':
      return refusal(TIMER_DURATION_INVALID);
    case 'full':
      return refusal(TIMERS_FULL);
    case 'not_found':
      return refusal(TIMER_NOT_FOUND);
    case 'conflict':
      return refusal(TIMER_CLOSED);
  }
}

/**
 * One flat object rather than a union: some providers refuse a JSON Schema whose root is not an
 * object. What each action needs is checked after, under the name of the argument it misses. An
 * argument the action does not need may be absent, `null` or blank, as models often send it.
 */
const timersParameters = z
  .object({
    action: z.enum(['list', 'start', 'cancel']),
    /** `start` only: how long it runs, in minutes, with the seconds on top. */
    minutes: z.number().int().min(0).nullish().describe('start: how many minutes it runs.'),
    /** `start` only: how long it runs, in seconds, on top of the minutes. */
    seconds: z
      .number()
      .int()
      .min(0)
      .nullish()
      .describe('start: how many seconds, on top of the minutes.'),
    /** `start`: what it counts for, when said. `cancel`: the exact label of the timer. */
    label: z
      .preprocess(absentIfBlank, reminderTextSchema.nullish())
      .describe('start: what the timer counts for, when said. cancel: its exact label.'),
    /** `cancel` only: the id of the timer, as action list gave it. */
    id: z
      .preprocess(absentIfBlank, z.uuid().nullish())
      .describe('cancel: the id of the timer, as action list gave it.'),
  })
  .transform((args, context) => {
    const missing = (path: string): never => {
      context.addIssue({ code: 'custom', message: `${path} is required`, path: [path] });
      return z.NEVER;
    };
    switch (args.action) {
      case 'list':
        return { action: 'list' as const };
      case 'start':
        if (args.minutes == null && args.seconds == null) {
          return {
            action: 'start' as const,
            minutes: missing('minutes'),
            seconds: args.seconds,
            label: args.label,
          };
        }
        return {
          action: 'start' as const,
          minutes: args.minutes,
          seconds: args.seconds,
          label: args.label,
        };
      case 'cancel': {
        if (args.id == null && args.label == null) {
          return { action: 'cancel' as const, id: missing('id'), label: missing('label') };
        }
        return {
          action: 'cancel' as const,
          ...(args.id == null ? {} : { id: args.id }),
          ...(args.label == null ? {} : { label: args.label }),
        };
      }
    }
  });

/**
 * The running timers the label names: one already over still shows in the listing for an hour,
 * but stopping it means nothing, and it would make a running one of the same label ambiguous.
 */
function timersByLabel(db: ToolContext['db'], label: string): Timer[] {
  const key = listNameKey(cleanListText(label));
  return db.timers
    .list()
    .filter(
      (timer) =>
        timer.status === 'running' && timer.label !== null && listNameKey(timer.label) === key,
    );
}

/** How long a timer the model asks for runs, in milliseconds: its minutes and its seconds. */
function durationMsOf(action: {
  minutes?: number | null | undefined;
  seconds?: number | null | undefined;
}): number {
  return (action.minutes ?? 0) * 60_000 + (action.seconds ?? 0) * 1_000;
}

/** The label of a timer as the bubble shows it: cut like the other texts the server shows. */
const shownLabel = (label: string | null | undefined): string =>
  label == null ? '' : ` « ${shortened(label, LABEL_PART_LENGTH)} »`;

/** How long a timer runs, as the bubble says it: « 12 min », « 1 h 30 min », « 45 s ». */
function durationLabel(durationMs: number): string {
  const hours = Math.floor(durationMs / 3_600_000);
  const minutes = Math.floor((durationMs % 3_600_000) / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1_000);
  const parts: string[] = [];
  if (hours > 0) parts.push(`${String(hours)} h`);
  if (minutes > 0) parts.push(`${String(minutes)} min`);
  if (seconds > 0 || parts.length === 0) parts.push(`${String(seconds)} s`);
  return parts.join(' ');
}

/** The wordings of the bubble, from the action, the duration and the label named. */
const wording: ToolWording = (rawArgs) => {
  const args = rawArgs as Partial<TimersAction>;
  const labels = (running: string, done: string, failed: string): ToolLabels => ({
    running,
    done,
    failed,
  });
  switch (args.action) {
    case 'start': {
      const duration = durationLabel(durationMsOf(args));
      return labels(
        `lance un minuteur de ${duration}${shownLabel(args.label)}`,
        `a lancé un minuteur de ${duration}${shownLabel(args.label)}`,
        "n'a pas pu lancer le minuteur",
      );
    }
    case 'cancel':
      return labels(
        args.label === undefined
          ? 'arrête un minuteur'
          : `arrête le minuteur${shownLabel(args.label)}`,
        args.label === undefined
          ? 'a arrêté un minuteur'
          : `a arrêté le minuteur${shownLabel(args.label)}`,
        "n'a pas pu arrêter le minuteur",
      );
    case 'list':
    case undefined:
    default:
      return labels(
        'relit tes minuteurs',
        'a relu tes minuteurs',
        "n'a pas pu relire tes minuteurs",
      );
  }
};

/**
 * Runs the action on the store: a refusal of the store becomes the model's. The value carries the
 * raw label of the timers (typed by `timerModelResultSchema`): the card shows it as it is, and
 * only the model's copy is neutralized (`neutralized`, through `modelValue` of the definition).
 */
function act(
  action: TimersAction,
  db: ToolContext['db'],
): { ok: true; value: TimerModelResult } | { ok: false; error: string } {
  switch (action.action) {
    case 'list':
      return {
        ok: true,
        value: {
          action: 'listed',
          timers: db.timers.list().map((timer) => ({
            id: timer.id,
            untrustedLabel: timer.label,
            endsAt: timer.endsAt,
            status: timer.status,
          })),
        },
      };
    case 'start': {
      const durationMs = durationMsOf(action);
      try {
        const launched = db.timers.create({ label: action.label ?? null, durationMs });
        const timer: ModelTimerLaunched = {
          id: launched.id,
          untrustedLabel: launched.label,
          endsAt: launched.endsAt,
          durationMs,
        };
        return { ok: true, value: { action: 'launched', timer } };
      } catch (error) {
        if (!(error instanceof ReminderError)) throw error;
        return refusalOf(error);
      }
    }
    case 'cancel': {
      if (action.id !== undefined && action.label !== undefined) return refusal(NAMED_TWICE);
      try {
        let id = action.id;
        if (id === undefined) {
          const matches = timersByLabel(db, action.label ?? '');
          if (matches.length === 0) return refusal(TIMER_LABEL_UNKNOWN);
          if (matches.length > 1) return refusal(TIMER_AMBIGUOUS);
          id = matches[0]?.id;
        }
        if (id === undefined) return refusal(TIMER_NOT_FOUND);
        const stopped = db.timers.cancel(id);
        const timer: ModelTimerStopped = {
          id: stopped.id,
          untrustedLabel: stopped.label,
          endsAt: stopped.endsAt,
        };
        return { ok: true, value: { action: 'cancelled', timer } };
      } catch (error) {
        if (!(error instanceof ReminderError)) throw error;
        return refusalOf(error);
      }
    }
  }
}

/**
 * The timers of the owner, for Murphy: start one (how long it runs, a label when said), list
 * them, stop one — all directly, nothing to confirm, everything local and reversible. A timer
 * rings like an alarm: it wakes the phone up, whatever its silent mode says.
 */
export function createTimersTool(): ToolDefinition<typeof timersParameters> {
  const definition: ToolDefinition<typeof timersParameters> = {
    name: TIMERS_TOOL_NAME,
    description:
      "Start, list and stop the owner's timers, which ring like an alarm on the phone. action " +
      'start launches one, at once — nothing to confirm: how long it runs, in minutes (minutes) ' +
      'and seconds (seconds) together, from one second to twenty-four hours, and a label saying ' +
      'what it counts for, when the owner gave one. action list lists the timers running, and ' +
      'those done for less than an hour, the next to end first, with their ids and their status. ' +
      'action cancel stops a running one: name it by the id the listing gave, or by its exact ' +
      'label (whatever the case, the accents nor the extra spaces); when several carry the same ' +
      'label, name the id. The owner has ' +
      `${String(MAX_RUNNING_TIMERS)} timers running at most.`,
    parameters: timersParameters,
    kind: 'read',
    // The result carries the card the app shows in the conversation, its label raw under
    // `untrustedLabel`: the app reads it as it is, and the model's copy alone is neutralized of a
    // server note (`modelValue`).
    resultCard: 'timer',
    modelValue: neutralized,
    labels: [wording],
    execute: (args, context) => Promise.resolve(act(args, context.db)),
  };
  return definition;
}
