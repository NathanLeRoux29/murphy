import {
  briefingSettingsSchema,
  briefingTurnRequestSchema,
  DEFAULT_BRIEFING_SETTINGS,
  type BriefingConversationResponse,
  type BriefingSettings,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { readJson } from '../db/json.js';
import { BRIEFING_KEY } from '../db/settings.js';
import { invalidRequest } from '../errors.js';
import {
  DATE_FORMAT_MESSAGE,
  DATE_TOO_FAR_MESSAGE,
  greetingDateProblem,
} from '../greetings/dates.js';
import { briefingPrompt } from '../llm/briefingTurn.js';
import { localDateTime, serverTimeZone } from '../tools/date.js';
import { promptTurnState } from './promptTurns.js';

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

  /**
   * The conversation of the briefing of a day (#384), created or found again, where the app
   * launches the turn (`POST /conversations/:id/briefing-turn`) unless its briefing is written.
   * The day is the phone's own, checked against the server's: one day of gap is taken, no more.
   */
  app.post('/briefing/conversation', (request): BriefingConversationResponse => {
    const body = briefingTurnRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(DATE_FORMAT_MESSAGE);
    const { date } = body.data;
    const today = localDateTime(new Date(db.now()), serverTimeZone()).day;
    if (greetingDateProblem(date, today) !== undefined) throw invalidRequest(DATE_TOO_FAR_MESSAGE);
    const conversationId = db.briefing.dayConversation(date);
    const state = promptTurnState(db, conversationId, briefingPrompt(date));
    return { conversationId, written: state.kind === 'answered' };
  });

  done();
};
