import {
  briefingSettingsSchema,
  DEFAULT_BRIEFING_SETTINGS,
  type BriefingSettings,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { readJson } from '../db/json.js';
import { BRIEFING_KEY } from '../db/settings.js';
import { invalidRequest } from '../errors.js';

const INVALID_SETTINGS =
  'Les réglages du briefing doivent indiquer s’il est activé et une heure au format HH:MM.';

interface BriefingRoutesOptions {
  db: Db;
}

/** The stored settings, or the default ones when none are stored or they cannot be read. */
function readSettings(db: Db): BriefingSettings {
  const stored = db.settings.get(BRIEFING_KEY);
  if (stored === undefined) return DEFAULT_BRIEFING_SETTINGS;
  const parsed = briefingSettingsSchema.safeParse(readJson(stored));
  return parsed.success ? parsed.data : DEFAULT_BRIEFING_SETTINGS;
}

export const briefingRoutes: FastifyPluginCallback<BriefingRoutesOptions> = (app, { db }, done) => {
  app.get('/briefing/settings', (): BriefingSettings => readSettings(db));

  app.put('/briefing/settings', (request): BriefingSettings => {
    const body = briefingSettingsSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_SETTINGS);
    // Only the schema's keys are stored: an unknown key of the body is dropped by the parse.
    db.settings.put(BRIEFING_KEY, JSON.stringify(body.data));
    // Returned from the store, not from the request body, like the personality.
    return readSettings(db);
  });

  done();
};
