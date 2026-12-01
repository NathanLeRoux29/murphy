import { decideActionRequestSchema } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { conflict, invalidRequest } from '../errors.js';
import type { PendingDecisions } from '../stream/decisions.js';
import { parseActionId, parseId, requireConversation } from './params.js';

interface ActionRoutesOptions {
  db: Db;
  decisions: PendingDecisions;
}

export const actionRoutes: FastifyPluginCallback<ActionRoutesOptions> = (
  app,
  { db, decisions },
  done,
) => {
  /**
   * The owner's decision on an action card: it goes to the reply waiting for it, which then runs
   * the tool or not, and goes on. Answers 204 at once; the reply's stream says what follows.
   */
  app.post('/conversations/:id/actions/:actionId', (request, reply) => {
    const conversationId = parseId(request.params);
    const actionId = parseActionId(request.params);
    const body = decideActionRequestSchema.safeParse(request.body);
    if (!body.success) {
      throw invalidRequest('La décision doit être approved : true ou false.');
    }
    requireConversation(db, conversationId);
    // Unknown, already decided, or its reply is over (client gone, stopped, server closing).
    if (!decisions.decide(conversationId, actionId, body.data.approved)) {
      throw conflict("Aucune action n'attend cette décision.");
    }
    return reply.code(204).send();
  });

  done();
};
