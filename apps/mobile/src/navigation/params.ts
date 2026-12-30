import { calendarDaySchema } from '@murphy/shared';
import { z } from 'zod';

/** The identifiers of the server, as the shared schemas check them. */
const uuidSchema = z.uuid();

/**
 * An identifier read from the parameters of an address: kept only when it is one string in the
 * format of the server's identifiers (`z.uuid()`, as the shared schemas). Anything else (absent,
 * repeated in the address, another text) is ignored.
 */
export function uuidParam(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  return uuidSchema.safeParse(value).success ? value : undefined;
}

/**
 * A day read from the parameters of an address (`YYYY-MM-DD`, as the shared schemas check it):
 * anything else is ignored, as for `uuidParam`.
 */
export function dayParam(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  return calendarDaySchema.safeParse(value).success ? value : undefined;
}
