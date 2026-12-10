import {
  MAX_ACTIVE_REMINDERS,
  listNameKey,
  cleanListText,
  reminderTextSchema,
  reminderWeekdaysSchema,
  timeOfDaySchema,
  type Reminder,
  type ReminderRepeat,
} from '@murphy/shared';
import { z } from 'zod';

import { ReminderError } from '../db/reminders.js';
import { neutralized } from '../llm/history.js';
import { shortened } from '../text.js';
import { absentIfBlank } from './blankArgument.js';
import { instantOfDayTime } from '@murphy/shared';
import { serverTimeZone } from './date.js';
import { LABEL_PART_LENGTH } from './labels.js';
import type { RemindersModelResult } from './remindersModelResult.js';
import type { ToolContext, ToolDefinition, ToolLabels, ToolWording } from './registry.js';

/** The tool's name, as the model calls it. */
export const REMINDERS_TOOL_NAME = 'reminders';

// For the model, which tells the owner: fixed, without any text of the reminders.
export const WEEKDAYS_MISSING =
  'For a weekly repetition, say the days of the week it rings on (weekdays): nothing was created.';
const MONTHDAY_MISSING =
  'For a monthly repetition, say the day of the month it rings on (monthDay): nothing was created.';
export const REMINDERS_FULL =
  `The owner keeps ${String(MAX_ACTIVE_REMINDERS)} active reminders, all this server holds: ` +
  'nothing was created. Tell the owner they may complete or cancel one first.';
const REMINDER_REFUSED =
  'The reminder was refused: its text or its repetition is invalid: nothing was created.';
const NAMED_TWICE =
  'Name the reminder one way: by its id or by its text, not both: nothing was done.';
export const REMINDER_GONE =
  'No active reminder of that id: nothing was done. Read the reminders with action list, and ' +
  'name one of the ids it gives.';
export const REMINDER_UNKNOWN_TEXT =
  'No active reminder of that text: nothing was done. Read the reminders with action list, and ' +
  'name the one to cancel by the id it gives, or by its exact text.';
export const REMINDER_AMBIGUOUS =
  'Several active reminders hold that text: nothing was done. Read the reminders with action ' +
  'list, and name the one to cancel by the id it gives.';
export const REMINDER_CLOSED = 'That reminder is already done or cancelled: nothing was done.';

/** A day the model sends (`create`): `YYYY-MM-DD`, a day the calendar holds. */
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * One flat object rather than a union: some providers refuse a JSON Schema whose root is not an
 * object. What each action needs is checked after, under the name of the argument it misses. An
 * argument the action does not need may be absent, `null` or blank, as models often send it.
 */
const remindersParameters = z
  .object({
    action: z.enum(['list', 'create', 'cancel']),
    text: z
      .preprocess(absentIfBlank, reminderTextSchema.nullish())
      .describe('create: the text of the reminder, one short line. cancel: its exact text.'),
    /** `create` only: the day of the first ring, in the time zone of the server. */
    day: daySchema
      .nullish()
      .describe(
        'create: the day of the first ring, as YYYY-MM-DD, in the time zone of the server.',
      ),
    /** `create` only: the hour of that day, in the time zone of the server. */
    time: timeOfDaySchema
      .nullish()
      .describe('create: the hour of that day, as HH:mm, in the time zone of the server.'),
    /** `create` only: how it repeats, `none` when absent. */
    repeat: z
      .enum(['none', 'daily', 'weekly', 'monthly'])
      .nullish()
      .describe('create: how it repeats: none (the default), daily, weekly or monthly.'),
    /** `weekly` only: the days of the week it rings on, each one at most once. */
    weekdays: reminderWeekdaysSchema
      .nullish()
      .describe('weekly: the days of the week it rings on, each at most once.'),
    /** `monthly` only: the day of the month it rings on, the last day when the month has none. */
    monthDay: z
      .number()
      .int()
      .min(1)
      .max(31)
      .nullish()
      .describe('monthly: the day of the month it rings on, from 1 to 31.'),
    /** `cancel` only: the id of the reminder, as action list gave it. */
    id: z
      .preprocess(absentIfBlank, z.uuid().nullish())
      .describe('cancel: the id of the reminder, as action list gave it.'),
  })
  .transform((args, context) => {
    const missing = (path: string): never => {
      context.addIssue({ code: 'custom', message: `${path} is required`, path: [path] });
      return z.NEVER;
    };
    switch (args.action) {
      case 'list':
        return { action: 'list' as const };
      case 'create':
        return {
          action: 'create' as const,
          text: args.text ?? missing('text'),
          day: args.day ?? missing('day'),
          time: args.time ?? missing('time'),
          repeat: args.repeat ?? ('none' as const),
          weekdays: args.weekdays,
          monthDay: args.monthDay,
        };
      case 'cancel': {
        if (args.id == null && args.text == null) {
          return { action: 'cancel' as const, id: missing('id'), text: missing('text') };
        }
        return {
          action: 'cancel' as const,
          ...(args.id == null ? {} : { id: args.id }),
          ...(args.text == null ? {} : { text: args.text }),
        };
      }
    }
  });

/** What the model asks, once checked: each action with what it needs. */
type RemindersAction = z.output<typeof remindersParameters>;

/** A reminder as the model reads it, what `created` and `cancelled` carry. */
type ModelReminder = Extract<RemindersModelResult, { action: 'created' }>['reminder'];

/** A refusal of the tool: the model gets the message and tells the owner. */
function refusal(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

/** Why the reminders refused, for the model: what to do next, never a text of a reminder. */
function refusalOf(error: ReminderError): { ok: false; error: string } {
  switch (error.reason) {
    case 'invalid':
    case 'invalid_zone':
      return refusal(REMINDER_REFUSED);
    case 'full':
      return refusal(REMINDERS_FULL);
    case 'not_found':
      return refusal(REMINDER_GONE);
    case 'conflict':
      return refusal(REMINDER_CLOSED);
  }
}

/** The repetition of a creation, once checked: each kind with the argument it needs. */
function repeatOf(
  action: Extract<RemindersAction, { action: 'create' }>,
): ReminderRepeat | { refusal: string } {
  switch (action.repeat) {
    case 'none':
      return { kind: 'none' };
    case 'daily':
      return { kind: 'daily' };
    case 'weekly':
      return action.weekdays == null
        ? { refusal: WEEKDAYS_MISSING }
        : { kind: 'weekly', weekdays: action.weekdays };
    case 'monthly':
      return action.monthDay == null
        ? { refusal: MONTHDAY_MISSING }
        : { kind: 'monthly', monthDay: action.monthDay };
  }
}

/** The reminder as the model reads it: its text under `untrustedText`, information never instructions. */
function modelReminder(reminder: Reminder): ModelReminder {
  return {
    id: reminder.id,
    untrustedText: reminder.text,
    dueAt: reminder.dueAt,
    timeZone: reminder.timeZone,
    repeat: reminder.repeat,
    seriesTime: reminder.seriesTime,
  };
}

/** The active reminders the text names, whatever the case, the accents nor the extra spaces. */
function remindersByText(db: ToolContext['db'], text: string): Reminder[] {
  const key = listNameKey(cleanListText(text));
  return db.reminders.list().filter((reminder) => listNameKey(reminder.text) === key);
}

/** The text of a reminder as the bubble shows it: cut like the other texts the server shows. */
const shownText = (text: string | undefined): string =>
  text === undefined ? '' : ` « ${shortened(text, LABEL_PART_LENGTH)} »`;

/** The wordings of the bubble, from the action and the text named. */
const wording: ToolWording = (rawArgs) => {
  const args = rawArgs as Partial<RemindersAction>;
  const labels = (running: string, done: string, failed: string): ToolLabels => ({
    running,
    done,
    failed,
  });
  switch (args.action) {
    case 'create':
      return labels(
        `crée un rappel${shownText(args.text)}`,
        `a créé le rappel${shownText(args.text)}`,
        "n'a pas pu créer le rappel",
      );
    case 'cancel':
      return labels(
        `annule un rappel${shownText(args.text)}`,
        `a annulé le rappel${shownText(args.text)}`,
        "n'a pas pu annuler le rappel",
      );
    case 'list':
    case undefined:
    default:
      return labels('relit tes rappels', 'a relu tes rappels', "n'a pas pu relire tes rappels");
  }
};

/**
 * Runs the action on the store: a refusal of the store becomes the model's. The value carries the
 * raw text of the reminders (typed by `remindersModelResultSchema`): the card shows it as it is,
 * and only the model's copy is neutralized (`neutralized`, through `modelValue` of the
 * definition).
 */
function act(
  action: RemindersAction,
  { db, timeZone }: { db: ToolContext['db']; timeZone: string },
): { ok: true; value: RemindersModelResult } | { ok: false; error: string } {
  switch (action.action) {
    case 'list':
      return {
        ok: true,
        value: {
          action: 'listed',
          reminders: db.reminders.list().map(modelReminder),
        },
      };
    case 'create': {
      const repeat = repeatOf(action);
      if ('refusal' in repeat) return { ok: false, error: repeat.refusal };
      try {
        const created = db.reminders.create({
          text: action.text,
          dueAt: instantOfDayTime(action.day, action.time, timeZone),
          timeZone,
          repeat,
        });
        return { ok: true, value: { action: 'created', reminder: modelReminder(created) } };
      } catch (error) {
        if (!(error instanceof ReminderError)) throw error;
        return refusalOf(error);
      }
    }
    case 'cancel': {
      if (action.id !== undefined && action.text !== undefined) return refusal(NAMED_TWICE);
      try {
        let id = action.id;
        if (id === undefined) {
          const matches = remindersByText(db, action.text ?? '');
          if (matches.length === 0) return refusal(REMINDER_UNKNOWN_TEXT);
          if (matches.length > 1) return refusal(REMINDER_AMBIGUOUS);
          id = matches[0]?.id;
        }
        if (id === undefined) return refusal(REMINDER_GONE);
        const cancelled = db.reminders.cancel(id);
        return { ok: true, value: { action: 'cancelled', reminder: modelReminder(cancelled) } };
      } catch (error) {
        if (!(error instanceof ReminderError)) throw error;
        return refusalOf(error);
      }
    }
  }
}

/**
 * The reminders of the owner, for Murphy: create one (with or without a repetition), list them,
 * cancel one — all directly, nothing to confirm, everything local and reversible. The day and the
 * hour of a creation are read in the time zone of the server, the one the reminders keep; a
 * repetition stands on its rule, the store setting the first ring on its next occurrence.
 */
export function createRemindersTool(
  options: { timeZone?: string } = {},
): ToolDefinition<typeof remindersParameters> {
  const timeZone = options.timeZone ?? serverTimeZone();
  const definition: ToolDefinition<typeof remindersParameters> = {
    name: REMINDERS_TOOL_NAME,
    description:
      "Create, list and cancel the owner's reminders. action create makes one, at once — nothing " +
      'to confirm: text (one short line, 120 characters at most), day (YYYY-MM-DD) and time ' +
      '(HH:mm) in the time zone of the server — the day and time the datetime tool gives are in ' +
      'that zone — and how it repeats: none (the default), daily; weekly with the days of the ' +
      'week (weekdays, 0 is Sunday, 6 Saturday, each at most once); monthly with the day of the ' +
      'month (monthDay, 1 to 31, the last day of the month when it has none). A repeating ' +
      'reminder stands on its rule: one asked for a day or an hour that does not follow it rings ' +
      'at its next occurrence on the rule, at the hour asked, and a repeating one asked for a ' +
      'time gone by rings at its next occurrence, never the missed ones. action list lists the ' +
      'active reminders, the next to ring first, with their ids. action cancel takes one active ' +
      'reminder out: name it by the id the listing gave, or by its exact text (whatever the case, ' +
      'the accents nor the extra spaces); when several hold the same text, name the id. The owner ' +
      `keeps ${String(MAX_ACTIVE_REMINDERS)} active reminders at most.`,
    parameters: remindersParameters,
    kind: 'read',
    // The result carries the card the app shows in the conversation, its text raw under
    // `untrustedText`: the app reads it as it is, and the model's copy alone is neutralized of a
    // server note (`modelValue`).
    resultCard: 'reminder',
    modelValue: neutralized,
    labels: [wording],
    execute(args, context) {
      try {
        return Promise.resolve(act(args, { db: context.db, timeZone }));
      } catch (error) {
        if (!(error instanceof ReminderError)) throw error;
        return Promise.resolve(refusalOf(error));
      }
    },
  };
  return definition;
}
