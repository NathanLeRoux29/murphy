import { z } from 'zod';
import { isVisibleText } from './text';

/*
 * What the app says of itself with each message it sends (`POST /conversations/:id/messages` and
 * its retry), in two headers: its version (`0.4.0`) and its system (`android 15`). Both optional:
 * the server reads only valid values, and ignores the others. It puts them in the context of an
 * issue Murphy proposes, never anything else of the app.
 */

/** The header of the app's version: `0.4.0`. */
export const APP_VERSION_HEADER = 'X-Murphy-App-Version';

/** The header of the app's system and its version: `android 15`. */
export const PLATFORM_HEADER = 'X-Murphy-Platform';

/** The longest value of either header, in code points once trimmed. */
export const MAX_CLIENT_INFO_LENGTH = 64;

/** One value: one line of visible text, bounded. */
export const clientInfoValueSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => Array.from(value).length <= MAX_CLIENT_INFO_LENGTH && isVisibleText(value));

/** What the app said of itself: a value that is missing or invalid reads as absent. */
export const clientInfoSchema = z.object({
  appVersion: clientInfoValueSchema.optional().catch(undefined),
  platform: clientInfoValueSchema.optional().catch(undefined),
});

export type ClientInfo = z.infer<typeof clientInfoSchema>;
