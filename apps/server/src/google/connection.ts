import type { GoogleConnectOutcome } from '@murphy/shared';
import type { Db } from '../db/client.js';
import { GMAIL_KEY } from '../db/settings.js';
import { NEVER } from '../timers.js';
import { GoogleError, type GoogleHttp } from './http.js';
import { createGoogleOAuth, grantedRights, revokeGoogleToken, type GoogleClient } from './oauth.js';

/** How the answer of the consent page ended: the words the command and the app both use. */
export type ConsentOutcome = Exclude<GoogleConnectOutcome, 'pending' | 'expired'>;

/** The outcomes where a connection was stored. */
export function isConnected(outcome: ConsentOutcome): boolean {
  return outcome === 'connected' || outcome === 'connectedWithoutGmail';
}

/**
 * Exchanges the code of the answer of the consent page (its query: `code`, or `error`), and
 * stores the connection when it holds the calendar right and a refresh token, with the address
 * of the account when Google verified it. Used by `google:connect` and by the callback of the
 * connection from the app, each with its own `redirectUri`. A refusal of Google (`disconnected`)
 * is not a failure of Google: the code is no longer valid, and nothing is stored. Without Gmail,
 * the calendar works all the same: the connection is kept. Never names a token nor the code.
 */
export async function exchangeConsent(
  query: URLSearchParams,
  {
    db,
    google,
    http,
    oauthUrl,
    verifier,
    redirectUri,
  }: {
    db: Pick<Db, 'googleConnection'>;
    google: GoogleClient;
    http: GoogleHttp;
    oauthUrl?: string | undefined;
    verifier: string;
    redirectUri: string;
  },
): Promise<ConsentOutcome> {
  const error = query.get('error');
  const code = query.get('code');
  if (error === 'access_denied') return 'denied';
  if (error !== null || code === null) return 'refusedByGoogle';
  const oauth = createGoogleOAuth({
    google,
    http,
    ...(oauthUrl === undefined ? {} : { oauthUrl }),
  });
  let exchange: { refreshToken: string | null; scopes: string[]; email: string | null };
  try {
    exchange = await oauth.exchangeCode({ code, verifier, redirectUri }, NEVER);
  } catch (caught) {
    const refused = caught instanceof GoogleError && caught.reason === 'disconnected';
    return refused ? 'codeRefused' : 'unavailable';
  }
  const scope = exchange.scopes.join(' ');
  const rights = grantedRights(scope);
  if (!rights.calendar) return 'noCalendarRight';
  if (exchange.refreshToken === null) return 'noRefreshToken';
  try {
    db.googleConnection.save({ refreshToken: exchange.refreshToken, scope, email: exchange.email });
  } catch {
    // The base refused the write: nothing is stored, and no token is named.
    return 'notStored';
  }
  return rights.gmail ? 'connected' : 'connectedWithoutGmail';
}

/**
 * How the disconnection went; the connection revoked is forgotten in every case. A new connection
 * made during the revocation is kept: the outcome is the one of the former token.
 */
export type ForgetOutcome = 'revoked' | 'alreadyGone' | 'failed' | 'none';

/**
 * Revokes the refresh token at Google, then forgets the connection, even when Google does not
 * answer (`failed`: the owner should then withdraw the access from the Google account). Google
 * answers 400 to the revocation of a token it no longer knows: the access is already gone
 * (withdrawn from the account), not an outage. Any other failure is one. The notifications of
 * the important mails are turned off with it: a new connection never turns them on by itself.
 * Only the connection revoked is forgotten: one made from the app while Google answered holds
 * another token, still open at Google, and stays. Needs no client.
 */
export async function forgetConnection({
  db,
  http,
  oauthUrl,
}: {
  db: Pick<Db, 'googleConnection' | 'settings'>;
  http: GoogleHttp;
  oauthUrl?: string | undefined;
}): Promise<ForgetOutcome> {
  db.settings.put(GMAIL_KEY, JSON.stringify({ alerts: false }));
  const connection = db.googleConnection.get();
  if (connection === undefined) return 'none';
  const outcome = await revokeGoogleToken({ http, oauthUrl }, connection.refreshToken, NEVER).then(
    () => 'revoked' as const,
    (caught: unknown) =>
      caught instanceof GoogleError && caught.status === 400
        ? ('alreadyGone' as const)
        : ('failed' as const),
  );
  db.googleConnection.removeIfToken(connection.refreshToken);
  return outcome;
}
