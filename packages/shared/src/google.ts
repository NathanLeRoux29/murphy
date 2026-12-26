import { z } from 'zod';

/** What the Google connection allows, and the switch of the alerts of important mails. */
const rights = {
  /** Murphy reads and writes the calendar: a connection that holds its right and works. */
  calendar: z.boolean(),
  /** Murphy reads, writes and tidies up the mails: a connection that holds its right and works. */
  gmail: z.boolean(),
  /** The switch « Notifications des mails importants », as the owner left it. */
  mailAlerts: z.boolean(),
  /**
   * The server is ready for the connection from the app (`GOOGLE_REDIRECT_URL` and the client set):
   * the Settings then offer « Connecter Google ». Absent from older servers: false.
   */
  appConnect: z.boolean().default(false),
};

/**
 * The address of the connected Google account, read in what Google said at the connection and
 * kept only when Google verified it; `null` when unknown (a connection made before, say). Absent
 * from older servers: `null`.
 */
const email = z.string().min(1).max(320).nullable().default(null);

/**
 * The state of the Google connection for the Settings (`GET /google/status`), one for the calendar
 * and Gmail. `disconnected`: never connected, disconnected, or not configured on the server.
 * `expired`: Google withdrew the access, to connect again. `connected`: since `connectedAt`, with
 * the account `email`; `gmail` false when the connection holds the calendar alone (made before
 * Gmail, or with Gmail unticked).
 */
export const googleStatusResponseSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('disconnected'), ...rights }),
  z.object({ state: z.literal('expired'), connectedAt: z.iso.datetime(), email, ...rights }),
  z.object({ state: z.literal('connected'), connectedAt: z.iso.datetime(), email, ...rights }),
]);
export type GoogleStatusResponse = z.infer<typeof googleStatusResponseSchema>;

/**
 * A connection from the app has begun (`POST /google/connect`): the app opens `address`, Google's
 * consent page, then asks for the outcome of the attempt `id` once back.
 */
export const googleConnectResponseSchema = z.object({
  id: z.string().min(1).max(200),
  address: z.url({ protocol: /^https?$/ }),
});
export type GoogleConnectResponse = z.infer<typeof googleConnectResponseSchema>;

/**
 * How an attempt went, the same words as `google:connect`: `pending` while Google has not sent the
 * browser back, `expired` once the attempt is forgotten (10 minutes, a restart of the server).
 */
export const googleConnectOutcomeSchema = z.enum([
  'pending',
  'connected',
  'connectedWithoutGmail',
  'denied',
  'noCalendarRight',
  'noRefreshToken',
  'codeRefused',
  'refusedByGoogle',
  'unavailable',
  'notStored',
  'expired',
]);
export type GoogleConnectOutcome = z.infer<typeof googleConnectOutcomeSchema>;

/** The outcome of an attempt (`GET /google/connect/:id`). */
export const googleConnectAttemptResponseSchema = z.object({ outcome: googleConnectOutcomeSchema });
export type GoogleConnectAttemptResponse = z.infer<typeof googleConnectAttemptResponseSchema>;

/**
 * How the disconnection went (`DELETE /google/connection`); the connection revoked is forgotten
 * by the server in every case (a new one made meanwhile is kept). `revoked`: Google withdrew the access; `alreadyGone`: it was already
 * withdrawn; `failed`: Google did not answer, the owner should withdraw it from the account;
 * `none`: there was no connection.
 */
export const googleDisconnectResponseSchema = z.object({
  result: z.enum(['revoked', 'alreadyGone', 'failed', 'none']),
});
export type GoogleDisconnectResponse = z.infer<typeof googleDisconnectResponseSchema>;
