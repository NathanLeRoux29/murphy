import {
  DEFAULT_PERSONALITY,
  PERSONALITY_MAX_LENGTH,
  personalityResponseSchema,
  type PersonalityResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { PERSONALITY_KEY } from '../db/settings.js';
import { invalidRequest } from '../errors.js';

interface PersonalityRoutesOptions {
  db: Db;
}

export const personalityRoutes: FastifyPluginCallback<PersonalityRoutesOptions> = (
  app,
  { db },
  done,
) => {
  app.get('/personality', (): PersonalityResponse => {
    const stored = db.settings.get(PERSONALITY_KEY);
    return { text: stored ?? DEFAULT_PERSONALITY };
  });

  app.put('/personality', (request): PersonalityResponse => {
    const body = personalityResponseSchema.safeParse(request.body);
    if (!body.success) {
      throw invalidRequest(
        `La personnalité doit contenir entre 1 et ${String(PERSONALITY_MAX_LENGTH)} caractères.`,
      );
    }
    db.settings.put(PERSONALITY_KEY, body.data.text);
    // Returned from the store, not from the request body, like the renamed conversation row.
    return { text: db.settings.get(PERSONALITY_KEY) ?? DEFAULT_PERSONALITY };
  });

  done();
};
