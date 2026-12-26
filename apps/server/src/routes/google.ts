import type {
  GoogleConnectAttemptResponse,
  GoogleConnectResponse,
  GoogleDisconnectResponse,
  GoogleStatusResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { GOOGLE_CALLBACK_PATH, type Config } from '../config.js';
import type { Db } from '../db/client.js';
import { AppError } from '../errors.js';
import { readGmailSettings } from '../gmail/watch.js';
import { createAppConnect } from '../google/appConnect.js';
import { forgetConnection } from '../google/connection.js';
import { createGoogleHttp } from '../google/http.js';
import { grantedRights } from '../google/oauth.js';

interface GoogleRoutesOptions {
  db: Db;
  /** The client of the config: without it, Google is never connected. */
  google: Config['google'];
  /** Google's OAuth endpoints, unless a test gives its fake's. */
  oauthUrl?: string;
  /** Google's consent page, unless a test gives its fake's. */
  consentUrl?: string;
}

/** Attempts started per minute, at most: each one opens Google's consent page. */
const CONNECT_RATE_LIMIT_MAX = 10;

/** Returns from Google per minute and per address, at most: the route asks for no access code. */
const CALLBACK_RATE_LIMIT_MAX = 30;

/** Where the browser goes back once Google answered: the app, with the id of the attempt only. */
const APP_RETURN = 'murphy://google';

const NOT_CONFIGURED = 'La connexion à Google depuis l’appli n’est pas préparée sur le serveur.';

const EXPIRED_PAGE =
  'Cette page de connexion n’est plus valable : recommence depuis l’appli Murphy.';

/** The headers of what the callback answers: nothing kept, nothing sent further. */
const CALLBACK_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
} as const;

export const googleRoutes: FastifyPluginCallback<GoogleRoutesOptions> = (
  app,
  { db, google, oauthUrl, consentUrl },
  done,
) => {
  const http = createGoogleHttp();
  // The connection from the app needs the client and the callback address, both: none otherwise.
  const attempts =
    google === null || google.redirectUrl === null
      ? null
      : createAppConnect({
          db,
          google,
          redirectUrl: google.redirectUrl,
          http,
          oauthUrl,
          consentUrl,
        });

  /**
   * The state of the Google connection for the Settings, read in the base alone: Google is never
   * asked, the screen reads it at each opening. The rights work only while `connected`; a
   * connection made before Gmail holds the calendar alone, and Gmail is then not connected.
   */
  app.get('/google/status', (): GoogleStatusResponse => {
    const mailAlerts = readGmailSettings(db).alerts;
    const appConnect = attempts !== null;
    const connection = google === null ? undefined : db.googleConnection.get();
    if (connection === undefined) {
      return { state: 'disconnected', calendar: false, gmail: false, mailAlerts, appConnect };
    }
    const connectedAt = new Date(connection.connectedAt).toISOString();
    const { email } = connection;
    if (connection.state === 'expired') {
      const rights = { calendar: false, gmail: false };
      return { state: 'expired', connectedAt, email, ...rights, mailAlerts, appConnect };
    }
    const rights = grantedRights(connection.scope);
    return { state: 'connected', connectedAt, email, ...rights, mailAlerts, appConnect };
  });

  /** Starts a connection from the app: the address of Google's consent page to open. */
  app.post(
    '/google/connect',
    { config: { rateLimit: { max: CONNECT_RATE_LIMIT_MAX, timeWindow: '1 minute' } } },
    (_request, reply): GoogleConnectResponse => {
      if (attempts === null) throw new AppError(409, 'conflict', NOT_CONFIGURED, 'not_configured');
      void reply.header('cache-control', 'no-store');
      return attempts.start();
    },
  );

  /** How an attempt went; `expired` when unknown or forgotten, never 404. */
  app.get('/google/connect/:id', (request, reply): GoogleConnectAttemptResponse => {
    const { id } = request.params as { id: string };
    void reply.header('cache-control', 'no-store');
    return { outcome: attempts?.outcome(id) ?? 'expired' };
  });

  /**
   * Where Google sends the browser back, through the HTTPS address of Tailscale: the only route
   * without the access code, protected by the `state` of a living attempt, served once. Its
   * query (the code, the `state`) is read from the address of the request, which the log never
   * writes whole (`buildLoggerOptions` keeps the path alone). The browser then goes back to the
   * app with the id of the attempt, never the code nor the `state`.
   */
  app.get(
    GOOGLE_CALLBACK_PATH,
    {
      // A HEAD would run the exchange as well: GET only.
      exposeHeadRoute: false,
      config: {
        withoutAccessCode: true,
        rateLimit: { max: CALLBACK_RATE_LIMIT_MAX, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      const query = new URL(request.url, 'http://murphy.invalid').searchParams;
      const id = attempts === null ? undefined : await attempts.callback(query);
      if (id === undefined) {
        return reply
          .code(404)
          .headers({
            ...CALLBACK_HEADERS,
            'content-type': 'text/html; charset=utf-8',
            'content-security-policy': "default-src 'none'",
          })
          .send(
            `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Murphy</title></head><body><p>${EXPIRED_PAGE}</p></body></html>`,
          );
      }
      return reply
        .code(302)
        .headers({ ...CALLBACK_HEADERS, location: `${APP_RETURN}?attempt=${id}` })
        .send();
    },
  );

  /**
   * Disconnects Google, as `google:disconnect` does: revokes the access at Google, then forgets
   * it, even when Google does not answer. Needs no client.
   */
  app.delete('/google/connection', async (): Promise<GoogleDisconnectResponse> => ({
    result: await forgetConnection({ db, http, oauthUrl }),
  }));

  done();
};
