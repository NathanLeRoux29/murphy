import { array, object, string, type ZodType } from 'zod';

import { systemTimers, type Timers } from '../timers.js';
import { readResponseAtMost } from '../web/boundedBody.js';

/** How long one request may take, answer read included. */
export const GOOGLE_TIMEOUT_MS = 10_000;

/** The largest answer read: a list of calendars or of a month of events, with a wide margin. */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * The largest error answer read, to find what it stands for (`invalid_grant`, a right missing, a
 * refusal): a few hundred bytes in practice.
 */
const MAX_ERROR_BYTES = 16 * 1024;

type GoogleFailure = 'unavailable' | 'unreadable' | 'disconnected' | 'notFound' | 'refused';

/**
 * Why Google refused a request it will refuse again: its limit of mails sent a day reached
 * (`sending_limit`), an address it does not take (`address`), or another reason (`other`).
 */
export type GoogleRefusal = 'sending_limit' | 'address' | 'other';

/** Fixed messages: neither a token, nor the secret, nor the answer ever end up in them. */
const FAILURE_MESSAGES: Readonly<Record<GoogleFailure, string>> = {
  unavailable: 'Google unavailable.',
  unreadable: 'Google answer unreadable.',
  disconnected: 'Google connection lost.',
  notFound: 'Google resource not found.',
  refused: 'Google refused the request.',
};

/**
 * A failed request to Google. `unavailable`: Google cannot be reached, takes too long, or answers
 * an error. `unreadable`: its answer is too large or not the JSON expected. `disconnected`: Google
 * refused the grant (`invalid_grant`): the refresh token, or the code of the consent, is no longer
 * valid; or a right was withdrawn (a 403 `insufficientPermissions`). `notFound`: a 404, what was
 * asked for is not there (a mail gone, a history too old). `refused`: a request marked
 * `refusable` that Google will refuse again, `refusal` saying why. `status` is the HTTP status of
 * the answer, `null` without one; never the original error, nor a word of Google's answer.
 */
export class GoogleError extends Error {
  constructor(
    readonly reason: GoogleFailure,
    readonly status: number | null = null,
    readonly refusal: GoogleRefusal | null = null,
  ) {
    super(FAILURE_MESSAGES[reason]);
    this.name = 'GoogleError';
  }
}

/**
 * One request: a `POST` of `form` (`application/x-www-form-urlencoded`, the way of OAuth), a
 * `POST`, `PATCH` or `DELETE` of `json` for a write of the calendar, a `GET` otherwise.
 * `accessToken` goes in the `authorization` header only; `ifMatch`, the version of an event, in
 * `If-Match`.
 */
export interface GoogleRequest {
  url: string;
  method?: 'POST' | 'PATCH' | 'DELETE';
  form?: Readonly<Record<string, string>>;
  json?: unknown;
  accessToken?: string;
  ifMatch?: string;
  /** The largest answer read; `MAX_RESPONSE_BYTES` by default (an attachment needs more). */
  maxBytes?: number;
  /** How long the request may take, answer read included; `GOOGLE_TIMEOUT_MS` by default. */
  timeoutMs?: number;
  /**
   * A request Google may refuse for good, the sending of a mail: a 400, or any 429 (the limit
   * of the day), fails as `refused`, never to be tried again.
   */
  refusable?: boolean;
}

/** The requests to Google, OAuth and the calendar alike: injected, so that tests use a fake. */
export interface GoogleHttp {
  /**
   * The answer, checked by `schema`. Rejects with a `GoogleError`, or the signal's reason once it
   * aborts.
   */
  json<T>(request: GoogleRequest, schema: ZodType<T>, signal: AbortSignal): Promise<T>;
  /** Sends the request, its answer left unread; rejects like `json`. */
  send(request: GoogleRequest, signal: AbortSignal): Promise<void>;
}

const grantErrorSchema = object({ error: string() });

/** The error answer of Google's APIs, read tolerantly: what tells a refusal from an outage. */
const apiErrorSchema = object({
  error: object({
    message: string().optional(),
    status: string().optional(),
    errors: array(object({ reason: string().optional() })).optional(),
    details: array(object({ reason: string().optional() })).optional(),
  }),
});

/** The reasons Google gives when the access token lacks the right asked (Gmail unticked since). */
const MISSING_RIGHT = new Set(['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT']);

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    return undefined;
  }
}

/** Why Google refused a mail, out of the message of its answer: only the kind is kept. */
function refusalOf(status: number, message: string): GoogleRefusal | undefined {
  // Any 429 of a sending is the limit of the day: trying again at once would only fail again.
  if (status === 429) return 'sending_limit';
  if (status !== 400) return undefined;
  return /invalid (to|cc|bcc|from) header|recipient|address/i.test(message) ? 'address' : 'other';
}

/**
 * The failure an error answer stands for: `disconnected` for `invalid_grant` or a right missing,
 * `notFound` for a 404, `refused` for a refusal of a `refusable` request, an outage otherwise.
 * The answer is read, bounded, to tell them apart, and nothing of it is kept.
 */
async function failureOf(response: Response, refusable: boolean): Promise<GoogleError> {
  const { status } = response;
  const bytes = await readResponseAtMost(response, MAX_ERROR_BYTES);
  const body = bytes === null ? undefined : parseJson(bytes);
  if (grantErrorSchema.safeParse(body).data?.error === 'invalid_grant') {
    return new GoogleError('disconnected', status);
  }
  const api = apiErrorSchema.safeParse(body).data?.error;
  const reasons = [...(api?.errors ?? []), ...(api?.details ?? [])].map(({ reason }) => reason);
  if (
    status === 403 &&
    reasons.some((reason) => reason !== undefined && MISSING_RIGHT.has(reason))
  ) {
    return new GoogleError('disconnected', status);
  }
  if (status === 404) return new GoogleError('notFound', status);
  const refusal = refusable ? refusalOf(status, api?.message ?? '') : undefined;
  if (refusal !== undefined) return new GoogleError('refused', status, refusal);
  return new GoogleError('unavailable', status);
}

/**
 * The requests to Google: `GOOGLE_TIMEOUT_MS` each unless the request gives its own delay, answer
 * read included; a redirect is never followed; the answer is bounded (`MAX_RESPONSE_BYTES`, or
 * the bound of the request) and checked. Errors are `GoogleError`s
 * with a fixed message: no token, no secret, no answer, never the original error.
 */
export function createGoogleHttp({ timers = systemTimers }: { timers?: Timers } = {}): GoogleHttp {
  /** Carries the request out, then `read` reads its 2xx answer, all within the delay. */
  async function request<T>(
    {
      url,
      method,
      form,
      json,
      accessToken,
      ifMatch,
      timeoutMs = GOOGLE_TIMEOUT_MS,
      refusable = false,
    }: GoogleRequest,
    signal: AbortSignal,
    read: (response: Response) => Promise<T>,
  ): Promise<T> {
    const timeout = new AbortController();
    const timer = timers.setTimeout(() => {
      timeout.abort();
    }, timeoutMs);
    try {
      const response = await fetch(url, {
        method: form === undefined ? (method ?? 'GET') : 'POST',
        headers: {
          accept: 'application/json',
          'user-agent': 'murphy-server',
          ...(accessToken === undefined ? {} : { authorization: `Bearer ${accessToken}` }),
          ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }),
          ...(form === undefined
            ? json === undefined
              ? {}
              : { 'content-type': 'application/json' }
            : { 'content-type': 'application/x-www-form-urlencoded' }),
        },
        ...(form === undefined
          ? json === undefined
            ? {}
            : { body: JSON.stringify(json) }
          : { body: new URLSearchParams(form).toString() }),
        redirect: 'error',
        signal: AbortSignal.any([signal, timeout.signal]),
      });
      if (!response.ok) throw await failureOf(response, refusable);
      return await read(response);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof GoogleError) throw error;
      // Network failure, refused redirect, timeout: never the original error, nor its cause.
      throw new GoogleError('unavailable');
    } finally {
      timers.clearTimeout(timer);
    }
  }

  return {
    json: (init, schema, signal) =>
      request(init, signal, async (response) => {
        const bytes = await readResponseAtMost(response, init.maxBytes ?? MAX_RESPONSE_BYTES);
        const parsed = bytes === null ? undefined : schema.safeParse(parseJson(bytes));
        if (parsed?.success !== true) throw new GoogleError('unreadable', response.status);
        return parsed.data;
      }),
    send: (init, signal) =>
      request(init, signal, async (response) => {
        await response.body?.cancel();
      }),
  };
}
