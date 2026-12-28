import { createHash, randomBytes } from 'node:crypto';
import type { GoogleConnectOutcome } from '@murphy/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { exchangeConsent } from './connection.js';
import type { GoogleHttp } from './http.js';
import { consentAddress, createPkce, newState, type GoogleClient } from './oauth.js';

/**
 * How long an attempt waits for the answer of Google, then how long its outcome stays readable by
 * the app once known.
 */
export const ATTEMPT_LIFETIME_MS = 10 * 60_000;

/** The attempts alive at the same time, at most: a new one makes the oldest go. */
export const MAX_ATTEMPTS = 5;

/**
 * Whether the connection to Google can be made from the app (#503): the client and the callback
 * address, both. `/google/status` says it as `appConnect`; the texts that send the owner to
 * connect Google again name the place with it (#570): Réglages › Google, else the PC.
 */
export function appConnectReady(
  google: Config['google'],
): google is NonNullable<Config['google']> & { readonly redirectUrl: string } {
  return google !== null && google.redirectUrl !== null;
}

/** One connection from the app, between `POST /google/connect` and the reading of its outcome. */
interface Attempt {
  readonly id: string;
  /** The hash of its `state`, the key Google's answer finds it by. */
  readonly stateKey: string;
  readonly verifier: string;
  readonly createdAt: number;
  /** Google's answer came back: never served twice. */
  served: boolean;
  outcome: GoogleConnectOutcome;
  /** When the outcome became known. */
  settledAt?: number;
}

export interface AppConnect {
  /** Starts an attempt: its id, for the app, and the address of Google's consent page. */
  start(): { id: string; address: string };
  /** How the attempt `id` went; `expired` once it is unknown or forgotten. */
  outcome(id: string): GoogleConnectOutcome;
  /**
   * Google's answer, brought back by the browser to the callback (its query: `state`, then `code`
   * or `error`): exchanges the code of the attempt the `state` names, once, and notes its outcome.
   * Resolves with the id of the attempt; `undefined` when the `state` names none alive, or one
   * already served, and nothing is done.
   */
  callback(query: URLSearchParams): Promise<string | undefined>;
}

/** The key of a `state`: its hash, so that the lookup tells nothing of the states alive. */
function keyOf(state: string): string {
  return createHash('sha256').update(state).digest('base64url');
}

/**
 * The attempts of the connection from the app, in memory only: a restart of the server forgets
 * them. Each has an id and a `state` drawn at random (32 bytes each), its PKCE verifier, and
 * lives 10 minutes; its outcome, once known, 10 minutes more. The tokens never leave the server:
 * the app only ever gets the id and the outcome.
 */
export function createAppConnect({
  db,
  google,
  redirectUrl,
  http,
  oauthUrl,
  consentUrl,
  now = Date.now,
}: {
  db: Pick<Db, 'googleConnection'>;
  google: GoogleClient;
  /** `GOOGLE_REDIRECT_URL`: the callback of the server, in Tailscale's HTTPS. */
  redirectUrl: string;
  http: GoogleHttp;
  oauthUrl?: string | undefined;
  consentUrl?: string | undefined;
  now?: () => number;
}): AppConnect {
  /** In the order of their creation: the first is the oldest. */
  const attempts = new Map<string, Attempt>();
  const byState = new Map<string, Attempt>();

  function forget(attempt: Attempt): void {
    attempts.delete(attempt.id);
    byState.delete(attempt.stateKey);
  }

  /**
   * Forgets the attempts out of time: unanswered for 10 minutes, or whose outcome is known for
   * 10 minutes. One being exchanged waits for Google, whose requests have their own deadline.
   */
  function sweep(): void {
    const at = now();
    for (const attempt of attempts.values()) {
      const since = attempt.settledAt ?? (attempt.served ? undefined : attempt.createdAt);
      if (since !== undefined && at - since >= ATTEMPT_LIFETIME_MS) forget(attempt);
    }
  }

  return {
    start() {
      sweep();
      for (const oldest of attempts.values()) {
        if (attempts.size < MAX_ATTEMPTS) break;
        forget(oldest);
      }
      const { verifier, challenge } = createPkce();
      const state = newState();
      const attempt: Attempt = {
        id: randomBytes(32).toString('base64url'),
        stateKey: keyOf(state),
        verifier,
        createdAt: now(),
        served: false,
        outcome: 'pending',
      };
      attempts.set(attempt.id, attempt);
      byState.set(attempt.stateKey, attempt);
      const address = consentAddress({
        ...(consentUrl === undefined ? {} : { consentUrl }),
        clientId: google.clientId,
        redirectUri: redirectUrl,
        challenge,
        state,
      });
      return { id: attempt.id, address };
    },

    outcome(id) {
      sweep();
      return attempts.get(id)?.outcome ?? 'expired';
    },

    async callback(query) {
      sweep();
      const state = query.get('state');
      const attempt = state === null ? undefined : byState.get(keyOf(state));
      if (attempt === undefined || attempt.served) return undefined;
      attempt.served = true;
      try {
        attempt.outcome = await exchangeConsent(query, {
          db,
          google,
          http,
          oauthUrl,
          verifier: attempt.verifier,
          redirectUri: redirectUrl,
        });
      } catch {
        // A failure no outcome foresees: the base write comes last and is caught on its own, so
        // nothing was stored. Settled all the same, so that the attempt does not stay pending,
        // holding one of the places, forever.
        attempt.outcome = 'notStored';
      }
      attempt.settledAt = now();
      return attempt.id;
    },
  };
}
