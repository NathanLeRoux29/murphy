import {
  renameConversationRequestSchema,
  type Conversation,
  type ConversationListResponse,
  type MessageListResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import type { Documents } from '../documents/service.js';
import { conflict, invalidRequest, notFound } from '../errors.js';
import type { Photos } from '../photos/service.js';
import type { ActiveReplies, TitleGenerations } from '../stream/reply.js';
import { parseId, requireConversation } from './params.js';

interface ConversationRoutesOptions {
  db: Db;
  activeReplies: ActiveReplies;
  titles: TitleGenerations;
  photos: Photos;
  documents: Documents;
}

const ACTION_RUNNING =
  "Une action de cette conversation est en cours. Réessaie une fois qu'elle est terminée.";

export const conversationRoutes: FastifyPluginCallback<ConversationRoutesOptions> = (
  app,
  { db, activeReplies, titles, photos, documents },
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

  app.delete('/conversations/:id', async (request, reply) => {
    const id = parseId(request.params);
    // Its tool may be writing outside: the action and its result must outlive the request.
    if (db.actions.runningIn(id)) throw conflict(ACTION_RUNNING);
    // A reply in progress stops here; its final update finds no row and changes nothing.
    activeReplies.abort(id);
    // So does a title being generated: it would have no conversation to name.
    titles.abort(id);
    // The rows of the photos and documents go with the messages (the text of the documents too);
    // their files are erased once the conversation is gone.
    const photoIds = db.photos.idsInConversation(id);
    const documentIds = db.documents.idsInConversation(id);
    if (!db.conversations.remove(id)) throw notFound('Conversation introuvable.');
    await Promise.all([photos.eraseFiles(photoIds), documents.eraseFiles(documentIds)]);
    return reply.code(204).send();
  });

  app.get('/conversations/:id/messages', (request): MessageListResponse => {
    const id = parseId(request.params);
    requireConversation(db, id);
    const messages = db.messages.list(id);
    // The reply in progress is the last row, not written yet: the app shows it as under way and
    // reads the conversation again until it is over (#526).
    const last = messages.at(-1);
    if (last?.role !== 'assistant' || !activeReplies.running(id)) return { messages };
    return { messages: [...messages.slice(0, -1), { ...last, replying: true }] };
  });

  /**
   * The owner stops the reply in progress (#526): a client that leaves no longer stops it. Without
   * a reply in progress, nothing changes.
   */
  app.post('/conversations/:id/stop', (request, reply) => {
    const id = parseId(request.params);
    requireConversation(db, id);
    activeReplies.stop(id);
    return reply.code(204).send();
  });

  done();
};
