import type { GoogleStatusResponse } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { boolean, object } from 'zod';
import type { Db } from '../db/client.js';
import { readJson } from '../db/json.js';
import { GMAIL_KEY } from '../db/settings.js';
import { grantedRights } from '../google/oauth.js';

interface GoogleRoutesOptions {
  db: Db;
  /** `GOOGLE_CLIENT_ID` and its secret are set: without them, Google is never connected. */
  configured: boolean;
}

const gmailSettingsSchema = object({ alerts: boolean() });

/** The switch of the alerts of important mails, off unless stored on. */
function mailAlertsOn(db: Db): boolean {
  const stored = db.settings.get(GMAIL_KEY);
  if (stored === undefined) return false;
  return gmailSettingsSchema.safeParse(readJson(stored)).data?.alerts ?? false;
}

export const googleRoutes: FastifyPluginCallback<GoogleRoutesOptions> = (
  app,
  { db, configured },
  done,
) => {
  /**
   * The state of the Google connection for the Settings, read in the base alone: Google is never
   * asked, the screen reads it at each opening. The rights work only while `connected`; a
   * connection made before Gmail holds the calendar alone, and Gmail is then not connected.
   */
  app.get('/google/status', (): GoogleStatusResponse => {
    const mailAlerts = mailAlertsOn(db);
    const connection = configured ? db.googleConnection.get() : undefined;
    if (connection === undefined) {
      return { state: 'disconnected', calendar: false, gmail: false, mailAlerts };
    }
    const connectedAt = new Date(connection.connectedAt).toISOString();
    if (connection.state === 'expired') {
      return { state: 'expired', connectedAt, calendar: false, gmail: false, mailAlerts };
    }
    return { state: 'connected', connectedAt, ...grantedRights(connection.scope), mailAlerts };
  });

  done();
};
