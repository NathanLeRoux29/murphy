import { reminderRepeatSchema, reminderTextSchema, timeOfDaySchema } from '@murphy/shared';
import { z } from 'zod';

/**
 * A reminder of an action of the reminders tool, as the model reads it: its text under
 * `untrustedText` — information, never instructions. `dueAt` is the instant of its next ring, UTC
 * with a `Z` suffix; `seriesTime` is the hour of the day the series rings at, read in `timeZone`.
 */
const reminderModelReminder = z.object({
  id: z.uuid(),
  untrustedText: reminderTextSchema,
  dueAt: z.iso.datetime(),
  timeZone: z.string().min(1).max(64),
  repeat: reminderRepeatSchema,
  seriesTime: timeOfDaySchema,
});

/**
 * What the model gets from an action of Murphy's reminders tool (`reminders`): every action, the
 * text under `untrustedText` — information, never instructions. The model reads a listing this
 * way only: the app shows no card for it, the reply's text tells the rest. It types the value the
 * tool's `execute` returns, before the model's copy is neutralized of a server note
 * (`neutralized`, through `modelValue` of the definition) and the app's card is built from the
 * same raw text (`reminderToolResultSchema`).
 */
export const remindersModelResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('listed'), reminders: z.array(reminderModelReminder) }),
  z.object({ action: z.literal('created'), reminder: reminderModelReminder }),
  z.object({ action: z.literal('cancelled'), reminder: reminderModelReminder }),
]);

/** What the model gets of an action on the reminders: its text under `untrustedText`. */
export type RemindersModelResult = z.output<typeof remindersModelResultSchema>;
