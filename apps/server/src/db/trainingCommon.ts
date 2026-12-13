import type { z } from 'zod';
import { TrainingError } from './trainingError';

/** An instant of the base, in milliseconds, as the app reads it. */
export const iso = (instant: number) => new Date(instant).toISOString();

/** A row this code has just written is always readable: if not, it is a bug of its own. */
export function readable<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Donnée d'entraînement illisible.");
  return value;
}

/** The value `schema` makes of `input`, or the refusal `message` (`invalid`). */
export function checked<S extends z.ZodType>(
  schema: S,
  input: unknown,
  message: string,
): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new TrainingError('invalid', message);
  return parsed.data;
}
