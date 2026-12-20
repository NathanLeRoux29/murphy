import type { Db } from '../db/client.js';
import { NEVER, type Timers } from '../timers.js';
import { createGoogleHttp, GoogleError, type GoogleHttp } from './http.js';
import { createGoogleOAuth, type GoogleClient } from './oauth.js';

/** An access token is renewed this long before it expires: never used on its last minute. */
const RENEW_BEFORE_MS = 60_000;

/** Where the access tokens report a connection Google refused: never a token. */
export interface GoogleLog {
  warn(message: string): void;
}

/** The access tokens of the Google connection, the calendar's and Gmail's, kept in memory only. */
export interface GoogleAccess {
  /**
   * A valid access token. Fails as `disconnected` when Google is not connected, or no longer
   * (the connection is read at each call), with a `GoogleError` when Google fails, or with the
   * reason of `signal` once it aborts.
   */
  accessToken(signal: AbortSignal): Promise<string>;
  /** Forgets `accessToken`, refused by Google (a 401): the next call renews it. */
  forget(accessToken: string): void;
}

/** Waits for `work`, or for `signal`, whichever comes first: `work` itself is never stopped. */
function raced<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([work, aborted]).finally(() => {
    signal.removeEventListener('abort', onAbort);
  });
}

/**
 * The access tokens of the stored connection: one kept in memory and renewed one minute before it
 * expires, two calls at the same time sharing one renewal. A renewal Google refuses
 * (`invalid_grant`) marks the connection `expired`, with a log line that holds no token. A new
 * connection (another refresh token) makes the token kept forgotten; a connection removed, unused.
 */
export function createGoogleAccess({
  db,
  google,
  oauthUrl,
  timers,
  http = createGoogleHttp(timers === undefined ? {} : { timers }),
  now = Date.now,
  log,
}: {
  db: Pick<Db, 'googleConnection'>;
  google: GoogleClient;
  oauthUrl?: string;
  timers?: Timers;
  /** The requests to Google; give the one of the clients, so that one serves all. */
  http?: GoogleHttp;
  now?: () => number;
  log: GoogleLog;
}): GoogleAccess {
  const oauth = createGoogleOAuth({
    google,
    http,
    ...(oauthUrl === undefined ? {} : { oauthUrl }),
  });
  let kept: { refreshToken: string; accessToken: string; expiresAt: number } | undefined;
  let renewal: { refreshToken: string; done: Promise<string> } | undefined;

  async function renew(refreshToken: string): Promise<string> {
    const startedAt = now();
    try {
      const { accessToken, expiresInMs } = await oauth.refresh(refreshToken, NEVER);
      // A connection replaced or removed while the renewal ran: the token renewed is not kept for
      // it, the next call reads the connection again.
      if (db.googleConnection.get()?.refreshToken === refreshToken) {
        kept = { refreshToken, accessToken, expiresAt: startedAt + expiresInMs };
      }
      return accessToken;
    } catch (error) {
      if (error instanceof GoogleError && error.reason === 'disconnected') {
        db.googleConnection.markExpired(refreshToken);
        log.warn('google connection expired');
      }
      throw error;
    }
  }

  function shared(refreshToken: string): Promise<string> {
    if (renewal?.refreshToken === refreshToken) return renewal.done;
    const done = renew(refreshToken).finally(() => {
      if (renewal?.done === done) renewal = undefined;
    });
    renewal = { refreshToken, done };
    return done;
  }

  return {
    accessToken(signal) {
      if (signal.aborted) return Promise.reject(signal.reason as Error);
      const connection = db.googleConnection.get();
      if (connection?.state !== 'connected') {
        kept = undefined;
        return Promise.reject(new GoogleError('disconnected'));
      }
      const { refreshToken } = connection;
      if (kept?.refreshToken === refreshToken && now() < kept.expiresAt - RENEW_BEFORE_MS) {
        return Promise.resolve(kept.accessToken);
      }
      return raced(shared(refreshToken), signal);
    },
    forget(accessToken) {
      if (kept?.accessToken === accessToken) kept = undefined;
    },
  };
}
