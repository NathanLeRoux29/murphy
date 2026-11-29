import {
  renameConversationRequestSchema,
  type Conversation,
  type ConversationListResponse,
  type MessageListResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { invalidRequest, notFound } from '../errors.js';
import type { ActiveReplies } from '../stream/reply.js';
import { parseId, requireConversation } from './params.js';

interface ConversationRoutesOptions {
  db: Db;
  activeReplies: ActiveReplies;
}

export const conversationRoutes: FastifyPluginCallback<ConversationRoutesOptions> = (
  app,
  { db, activeReplies },
  done,
) => {
  app.get('/conversations', (): ConversationListResponse => ({
    conversations: db.conversations.list(),
  }));

  app.post('/conversations', (_request, reply): Conversation => {
    void reply.code(201);
    return db.conversations.create();
  });

  app.patch('/conversations/:id', (request): Conversation => {
    const id = parseId(request.params);
    const body = renameConversationRequestSchema.safeParse(request.body);
    if (!body.success) {
      throw invalidRequest('Le titre doit contenir entre 1 et 120 caractères.');
    }
    const renamed = db.conversations.rename(id, body.data.title);
    if (renamed === undefined) throw notFound('Conversation introuvable.');
    return renamed;
  });

  app.delete('/conversations/:id', (request, reply) => {
    const id = parseId(request.params);
    // A reply in progress stops here; its final update finds no row and changes nothing.
    activeReplies.abort(id);
    if (!db.conversations.remove(id)) throw notFound('Conversation introuvable.');
    return reply.code(204).send();
  });

  app.get('/conversations/:id/messages', (request): MessageListResponse => {
    const id = parseId(request.params);
    requireConversation(db, id);
    return { messages: db.messages.list(id) };
  });

  done();
};
