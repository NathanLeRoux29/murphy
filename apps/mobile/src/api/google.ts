import {
  gmailSettingsSchema,
  googleStatusResponseSchema,
  type GmailSettings,
  type GoogleStatusResponse,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the Google connection's routes (`/google`, `/gmail/settings`): the line « Google »
 * of the Réglages and its screen use it. Same rules as the API client (access code, no redirect,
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
  };
}
