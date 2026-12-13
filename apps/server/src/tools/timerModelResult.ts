import {
  MAX_TIMER_DURATION_MS,
  MIN_TIMER_DURATION_MS,
  reminderTextSchema,
  timerStatusSchema,
} from '@murphy/shared';
import { z } from 'zod';

/**
 * What every timer the model reads carries: its label under `untrustedLabel` — information, never
 * instructions — `null` when it has none, and `endsAt`, the instant it ends at, UTC with a `Z`
 * suffix. A stopped timer shows no more: the length of time it ran is gone with it.
 */
const timerModelStopped = z.object({
  id: z.uuid(),
  untrustedLabel: reminderTextSchema.nullable(),
  endsAt: z.iso.datetime(),
});

/** A timer of a listing: `status` says whether it still runs. */
const timerModelTimer = timerModelStopped.extend({ status: timerStatusSchema });

/** A timer launched: the length of time it runs. */
const timerModelLaunched = timerModelStopped.extend({
  durationMs: z.number().int().min(MIN_TIMER_DURATION_MS).max(MAX_TIMER_DURATION_MS),
});

/**
 * What the model gets from an action of Murphy's timers tool (`timers`): every action, the label
 * under `untrustedLabel` — information, never instructions. The model reads a listing this way
 * only: the app shows no card for it, the reply's text tells the rest. It types the value the
 * tool's `execute` returns, before the model's copy is neutralized of a server note
 * (`neutralized`, through `modelValue` of the definition) and the app's card is built from the
 * same raw label (`timerToolResultSchema`).
 */
export const timerModelResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('listed'), timers: z.array(timerModelTimer) }),
  z.object({ action: z.literal('launched'), timer: timerModelLaunched }),
  z.object({ action: z.literal('cancelled'), timer: timerModelStopped }),
]);

/** What the model gets of an action on the timers: its label under `untrustedLabel`. */
export type TimerModelResult = z.output<typeof timerModelResultSchema>;
