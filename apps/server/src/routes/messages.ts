import { createMessageRequestSchema, type Message } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { conflict, invalidRequest } from '../errors.js';
import type { LlmClient } from '../llm/client.js';
import { streamAssistantReply, type ActiveReplies, type ReplySettings } from '../stream/reply.js';
import { openSseStream, type SseStream } from '../stream/sse.js';
import { parseId, requireConversation } from './params.js';

interface MessageRoutesOptions {
  db: Db;
  llm: LlmClient;
  activeReplies: ActiveReplies;
  replySettings: ReplySettings;
}

export const messageRoutes: FastifyPluginCallback<MessageRoutesOptions> = (
  app,
  { db, llm, activeReplies, replySettings },
  done,
) => {
  app.post('/conversations/:id/messages', async (request, reply) => {
    // Every refusal is a JSON error: the stream opens only once nothing can be refused.
    const conversationId = parseId(request.params);
    const body = createMessageRequestSchema.safeParse(request.body);
    if (!body.success) {
      throw invalidRequest('Le message doit contenir entre 1 et 20000 caractères.');
    }
    requireConversation(db, conversationId);
    const controller = activeReplies.start(conversationId);
    if (controller === undefined) throw conflict('Une réponse est déjà en cours.');

    let userMessage: Message;
    let assistantMessage: Message;
    let stream: SseStream;
    try {
      // Both or neither: a user message is never saved without its reply row.
      [userMessage, assistantMessage] = db.transaction((): [Message, Message] => [
        db.messages.append({
          conversationId,
          role: 'user',
          content: body.data.content,
          status: 'complete',
        }),
        // Created before any text exists: a server stopped mid-reply leaves a coherent row.
        db.messages.append({
          conversationId,
          role: 'assistant',
          content: '',
          status: 'interrupted',
        }),
      ]);
      stream = openSseStream(reply);
    } catch (error) {
      // Nothing else would release the lock: the reply has not started.
      activeReplies.finish(conversationId, controller);
      throw error;
    }

    await streamAssistantReply({
      ...replySettings,
      db,
      llm,
      activeReplies,
      controller,
      stream,
      log: request.log,
      conversationId,
      userMessageId: userMessage.id,
      assistantMessageId: assistantMessage.id,
    });
  });

  done();
};
