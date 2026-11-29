import {
  renameConversationRequestSchema,
  type Conversation,
  type ConversationListResponse,
  type MessageListResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { invalidRequest, notFound } from '../errors.js';

const idSchema = z.uuid();

function parseId(params: unknown): string {
  const id = idSchema.safeParse((params as { id?: unknown }).id);
  if (!id.success) throw invalidRequest('Identifiant de conversation invalide.');
  return id.data;
}

export const conversationRoutes: FastifyPluginCallback<{ db: Db }> = (app, { db }, done) => {
  // `POST /conversations` takes no body: accept an empty one even when the
  // client declares a JSON content type (Fastify rejects that by default).
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, parsed) => {
    if (body === '') {
      parsed(null, undefined);
      return;
    }
    void parseJson(request, body as string, parsed);
  });

  const requireConversation = (id: string): void => {
    if (db.conversations.get(id) === undefined) throw notFound('Conversation introuvable.');
  };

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
    if (!db.conversations.remove(id)) throw notFound('Conversation introuvable.');
    return reply.code(204).send();
  });

  app.get('/conversations/:id/messages', (request): MessageListResponse => {
    const id = parseId(request.params);
    requireConversation(id);
    return { messages: db.messages.list(id) };
  });

  done();
};
