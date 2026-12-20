import { z } from 'zod';

/** What the Google connection allows, and the switch of the alerts of important mails. */
const rights = {
  /** Murphy reads and writes the calendar: a connection that holds its right and works. */
  calendar: z.boolean(),
  /** Murphy reads, writes and tidies up the mails: a connection that holds its right and works. */
  gmail: z.boolean(),
  /** The switch « Notifications des mails importants », as the owner left it. */
  mailAlerts: z.boolean(),
};

/**
 * The state of the Google connection for the Settings (`GET /google/status`), one for the calendar
 * and Gmail. `disconnected`: never connected, disconnected, or not configured on the server.
 * `expired`: Google withdrew the access, to connect again from the PC. `connected`: since
 * `connectedAt`; `gmail` false when the connection holds the calendar alone (made before Gmail, or
 * with Gmail unticked).
 */
export const googleStatusResponseSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('disconnected'), ...rights }),
  z.object({ state: z.literal('expired'), connectedAt: z.iso.datetime(), ...rights }),
  z.object({ state: z.literal('connected'), connectedAt: z.iso.datetime(), ...rights }),
]);
export type GoogleStatusResponse = z.infer<typeof googleStatusResponseSchema>;
