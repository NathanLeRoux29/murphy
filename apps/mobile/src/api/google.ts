import {
  gmailSettingsSchema,
  googleConnectAttemptResponseSchema,
  googleConnectResponseSchema,
  googleDisconnectResponseSchema,
  googleStatusResponseSchema,
  type GmailSettings,
  type GoogleConnectOutcome,
  type GoogleConnectResponse,
  type GoogleDisconnectResponse,
  type GoogleStatusResponse,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the Google connection's routes (`/google`, `/gmail/settings`): the line « Google »
 * of the Réglages and its screen use it, to read the state, to connect and to disconnect. Same rules as the API client (access code, no redirect,
 * timeout); an error keeps the server's message (the 409 of a switch turned on without Gmail).
 */
export interface GoogleClient {
  /**
   * The state of the Google connection, its rights (calendar, Gmail) and the switch of the
   * notifications of important mails. Read in the server's base alone: Google is not asked.
   */
  status(): Promise<GoogleStatusResponse>;
  /** Turns the notifications of important mails on or off: gives back what the server stored. */
  putGmailSettings(settings: GmailSettings): Promise<GmailSettings>;
  /**
   * Starts a connection from the app: the id of the attempt, and the address of Google's consent
   * page to open in the browser. A 409 when the server is not prepared for it.
   */
  connect(): Promise<GoogleConnectResponse>;
  /** How the attempt `id` went, once back from Google's page; `expired` once forgotten. */
  attempt(id: string): Promise<GoogleConnectOutcome>;
  /**
   * Disconnects Google: the server withdraws the access at Google, then forgets it, even when
   * Google does not answer (`failed`).
   */
  disconnect(): Promise<GoogleDisconnectResponse['result']>;
}

export function createGoogleClient(deps: ApiClientDeps): GoogleClient {
  const request = createRequester(deps);

  return {
    async status() {
      const data = await request({
        method: 'GET',
        path: '/google/status',
        status: 200,
        conversationRoute: false,
      });
      return validate(googleStatusResponseSchema, data);
    },
    async putGmailSettings(settings) {
      const data = await request({
        method: 'PUT',
        path: '/gmail/settings',
        body: settings,
        status: 200,
        conversationRoute: false,
      });
      return validate(gmailSettingsSchema, data);
    },
    async connect() {
      const data = await request({
        method: 'POST',
        path: '/google/connect',
        status: 200,
        conversationRoute: false,
      });
      return validate(googleConnectResponseSchema, data);
    },
    async attempt(id) {
      const data = await request({
        method: 'GET',
        path: `/google/connect/${encodeURIComponent(id)}`,
        status: 200,
        conversationRoute: false,
      });
      return validate(googleConnectAttemptResponseSchema, data).outcome;
    },
    async disconnect() {
      const data = await request({
        method: 'DELETE',
        path: '/google/connection',
        status: 200,
        conversationRoute: false,
      });
      return validate(googleDisconnectResponseSchema, data).result;
    },
  };
}
