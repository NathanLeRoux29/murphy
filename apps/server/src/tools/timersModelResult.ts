import {
  MAX_TIMER_DURATION_MS,
  MIN_TIMER_DURATION_MS,
  reminderTextSchema,
  timerStatusSchema,
} from '@murphy/shared';
import { z } from 'zod';

/**
 * A timer of an action of the timers tool, as the model reads it: its label under
 * `untrustedLabel` — information, never instructions — `null` when it has none. `endsAt` is the
 * instant it ends at, UTC with a `Z` suffix; `status` says whether it still runs.
 */
const timerModelTimer = z.object({
  id: z.uuid(),
  untrustedLabel: reminderTextSchema.nullable(),
  endsAt: z.iso.datetime(),
  status: timerStatusSchema,
});

/** A timer launched: like the listing's, its status replaced by the length of time it runs. */
const timerModelLaunched = z.object({
  id: z.uuid(),
  untrustedLabel: reminderTextSchema.nullable(),
  endsAt: z.iso.datetime(),
  durationMs: z.number().int().min(MIN_TIMER_DURATION_MS).max(MAX_TIMER_DURATION_MS),
});

/** A timer stopped: what it still shows of it, its label and its end, the length of time gone. */
const timerModelStopped = z.object({
  id: z.uuid(),
  untrustedLabel: reminderTextSchema.nullable(),
  endsAt: z.iso.datetime(),
});

/**
 * What the model gets from an action of Murphy's timers tool (`timers`): every action, the label
 * under `untrustedLabel` — information, never instructions. The model reads a listing this way
 * only: the app shows no card for it, the reply's text tells the rest. It types the value the
 * tool's `execute` returns, before the model's copy is neutralized of a server note
 * (`neutralized`, through `modelValue` of the definition) and the app's card is built from the
 * same raw label (`timerToolResultSchema`).
 */
export const timersModelResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('listed'), timers: z.array(timerModelTimer) }),
  z.object({ action: z.literal('launched'), timer: timerModelLaunched }),
  z.object({ action: z.literal('cancelled'), timer: timerModelStopped }),
]);

/** What the model gets of an action on the timers: its label under `untrustedLabel`. */
export type TimersModelResult = z.output<typeof timersModelResultSchema>;
