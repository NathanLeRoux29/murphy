import { object, string, type ZodType } from 'zod';

import { systemTimers, type Timers } from '../timers.js';
import { readResponseAtMost } from '../web/boundedBody.js';

/** How long one request may take, answer read included. */
export const GOOGLE_TIMEOUT_MS = 10_000;

/** The largest answer read: a list of calendars or of a month of events, with a wide margin. */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** The largest error answer read, to find `invalid_grant` in it: a few hundred bytes in practice. */
const MAX_ERROR_BYTES = 16 * 1024;

type GoogleFailure = 'unavailable' | 'unreadable' | 'disconnected';

/** Fixed messages: neither a token, nor the secret, nor the answer ever end up in them. */
const FAILURE_MESSAGES: Readonly<Record<GoogleFailure, string>> = {
  unavailable: 'Google unavailable.',
  unreadable: 'Google answer unreadable.',
  disconnected: 'Google connection lost.',
};

/**
 * A failed request to Google. `unavailable`: Google cannot be reached, takes too long, or answers
 * an error. `unreadable`: its answer is too large or not the JSON expected. `disconnected`: Google
 * refused the grant (`invalid_grant`): the refresh token, or the code of the consent, is no longer
 * valid. `status` is the HTTP status of the answer, `null` without one; never the original error.
 */
export class GoogleError extends Error {
  constructor(
    readonly reason: GoogleFailure,
    readonly status: number | null = null,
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

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    return undefined;
  }
}

/** The failure an error answer stands for: `disconnected` for `invalid_grant`, an outage otherwise. */
async function failureOf(response: Response): Promise<GoogleError> {
  const bytes = await readResponseAtMost(response, MAX_ERROR_BYTES);
  const grant = bytes === null ? undefined : grantErrorSchema.safeParse(parseJson(bytes)).data;
  const reason = grant?.error === 'invalid_grant' ? 'disconnected' : 'unavailable';
  return new GoogleError(reason, response.status);
}

/**
 * The requests to Google: `GOOGLE_TIMEOUT_MS` each, answer read included; a redirect is never
 * followed; the answer is bounded (`MAX_RESPONSE_BYTES`) and checked. Errors are `GoogleError`s
 * with a fixed message: no token, no secret, no answer, never the original error.
 */
export function createGoogleHttp({ timers = systemTimers }: { timers?: Timers } = {}): GoogleHttp {
  /** Carries the request out, then `read` reads its 2xx answer, all within the delay. */
  async function request<T>(
    { url, method, form, json, accessToken, ifMatch }: GoogleRequest,
    signal: AbortSignal,
    read: (response: Response) => Promise<T>,
  ): Promise<T> {
    const timeout = new AbortController();
    const timer = timers.setTimeout(() => {
      timeout.abort();
    }, GOOGLE_TIMEOUT_MS);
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
      if (!response.ok) throw await failureOf(response);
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
        const bytes = await readResponseAtMost(response, MAX_RESPONSE_BYTES);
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
