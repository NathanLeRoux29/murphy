import type { VoiceStatusResponse } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { VoiceAvailability } from '../voice/availability.js';

/**
 * The voice routes. `GET /voice`: what the voice services can do now, for the app's buttons and
 * the Réglages. Always 200: a service slow or absent is only `ready: false`.
 */
export const voiceRoutes: FastifyPluginCallback<{ availability: VoiceAvailability }> = (
  app,
  { availability },
  done,
) => {
  app.get('/voice', (): Promise<VoiceStatusResponse> => availability.status());
  done();
};
