import { z } from 'zod';

/**
 * The periods of the day the greetings come in, in order. `morning` runs to
 * noon, `midday` around lunch, `afternoon` to the evening, `evening` to bed
 * time, `night` through the small hours.
 */
export const GREETING_PERIODS = ['morning', 'midday', 'afternoon', 'evening', 'night'] as const;

export const greetingPeriodSchema = z.enum(GREETING_PERIODS);
export type GreetingPeriod = (typeof GREETING_PERIODS)[number];

// Length limits are counted in Unicode code points (zod 4), not UTF-16 code units, after trimming.
export const MAX_GREETING_TITLE_LENGTH = 45;
export const MAX_GREETING_SUBTITLE_LENGTH = 80;

/** The greeting Murphy shows for a period when a new conversation opens. */
export const greetingSchema = z.object({
  period: greetingPeriodSchema,
  title: z.string().trim().min(1).max(MAX_GREETING_TITLE_LENGTH),
  subtitle: z.string().trim().min(1).max(MAX_GREETING_SUBTITLE_LENGTH),
});

export type Greeting = z.infer<typeof greetingSchema>;

/** The most greetings one period takes, as the model is asked to prepare. */
export const GREETINGS_PER_PERIOD = 3;

/**
 * The whole batch one generation prepares: exactly `GREETINGS_PER_PERIOD`
 * greetings for every period, none missing, none extra. An output that does
 * not match is invalid, and nothing of it is recorded.
 */
export const greetingBatchSchema = z.object({
  greetings: z
    .array(greetingSchema)
    .length(GREETING_PERIODS.length * GREETINGS_PER_PERIOD)
    .refine(
      (greetings) =>
        GREETING_PERIODS.every(
          (period) =>
            greetings.filter((greeting) => greeting.period === period).length ===
            GREETINGS_PER_PERIOD,
        ),
      { error: 'Not exactly three greetings per period.' },
    ),
});

export type GreetingBatch = z.infer<typeof greetingBatchSchema>;

/** The answer of `GET /greetings`: the greetings of a date, empty until prepared. */
export const greetingsResponseSchema = z.object({
  greetings: z.array(greetingSchema),
});

export type GreetingsResponse = z.infer<typeof greetingsResponseSchema>;
