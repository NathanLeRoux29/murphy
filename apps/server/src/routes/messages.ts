import {
  APP_VERSION_HEADER,
  clientInfoSchema,
  createMessageRequestSchema,
  MAX_MESSAGE_LENGTH,
  MAX_PHOTOS_PER_MESSAGE,
  PLATFORM_HEADER,
  type ClientInfo,
  type Message,
} from '@murphy/shared';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { conflict, invalidRequest } from '../errors.js';
import type { LlmClient } from '../llm/client.js';
import type { ActionWatchers } from '../actions/watchers.js';
import { errorCode } from '../photos/files.js';
import type { Photos } from '../photos/service.js';
import {
  streamAssistantReply,
  type ActiveReplies,
  type PreviousReply,
  type ReplySettings,
  type TitleGenerations,
} from '../stream/reply.js';
import { openSseStream, type SseStream } from '../stream/sse.js';
import { parseId, requireConversation } from './params.js';

interface MessageRoutesOptions {
  db: Db;
  llm: LlmClient;
  activeReplies: ActiveReplies;
  titles: TitleGenerations;
  actionWatchers: ActionWatchers;
  replySettings: ReplySettings;
  /** Where the replies read the photos the model sees. */
  photos: Pick<Photos, 'read'>;
}

/** The rows a reply works on, prepared under the conversation's lock. */
interface ReplyRows {
  userMessageId: string;
  assistantMessageId: string;
  /** Set when the reply regenerates an existing row. */
  previous?: PreviousReply;
}

const INVALID_MESSAGE = 'Le message doit contenir entre 1 et 20000 caractères.';
const INVALID_PHOTO_MESSAGE =
  `Le message doit contenir un texte de ${String(MAX_MESSAGE_LENGTH)} caractères au plus, ` +
  `de 1 à ${String(MAX_PHOTOS_PER_MESSAGE)} photos différentes, ou les deux.`;
/** A photo unknown or taken: purged after an hour unsent, most likely. The app sends it again. */
const PHOTO_EXPIRED = 'Une photo a expiré, renvoie-la.';

/**
 * Whether the body of a message names photos, in a list that is not empty: its refusal then speaks
 * of them. Any other body gets the refusal of a text, as before photos.
 */
function namesPhotos(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false;
  const { photos } = body as { photos?: unknown };
  return Array.isArray(photos) && photos.length > 0;
}

/**
 * Saves the user message, its photos in the order given, and its reply row: all or nothing. A
 * photo unknown or already taken is a French 400.
 */
function appendExchange(
  db: Db,
  conversationId: string,
  content: string,
  photoIds: readonly string[],
): ReplyRows {
  return db.transaction(() => {
    const user = db.messages.append({ conversationId, role: 'user', content, status: 'complete' });
    for (const [position, photoId] of photoIds.entries()) {
      if (!db.photos.attach(photoId, user.id, position)) throw invalidRequest(PHOTO_EXPIRED);
    }
    return { userMessageId: user.id, assistantMessageId: appendReplyRow(db, conversationId).id };
  });
}

/**
 * What the app says of itself in its two headers, each read only when valid: absent, repeated or
 * invalid, it is ignored, and the message goes on.
 */
function clientInfo(request: FastifyRequest): ClientInfo {
  return clientInfoSchema.parse({
    appVersion: singleHeader(request, APP_VERSION_HEADER),
    platform: singleHeader(request, PLATFORM_HEADER),
  });
}

/**
 * The value of a header sent once; `undefined` when it is absent or repeated, for Node joins the
 * values of a repeated header into one (`0.4.0, 0.4.1`), which could pass for a valid one.
 */
function singleHeader(request: FastifyRequest, name: string): string | undefined {
  const { rawHeaders } = request.raw;
  const wanted = name.toLowerCase();
  const values = rawHeaders.filter(
    (value, index) => index % 2 === 1 && rawHeaders[index - 1]?.toLowerCase() === wanted,
  );
  return values.length === 1 ? values[0] : undefined;
}

/** Created before any text exists: a server stopped mid-reply leaves a coherent row. */
function appendReplyRow(db: Db, conversationId: string): Message {
  return db.messages.append({
    conversationId,
    role: 'assistant',
    content: '',
    status: 'interrupted',
  });
}

/**
 * The rows of a retry: the last reply when it did not complete, regenerated in
 * place, or a new reply row when the server stopped between saving the user
 * message and its reply. Anything else is a French 409.
 */
function retryRows(db: Db, conversationId: string): ReplyRows {
  const messages = db.messages.list(conversationId);
  const last = messages.at(-1);
  if (last?.role === 'user') {
    return { userMessageId: last.id, assistantMessageId: appendReplyRow(db, conversationId).id };
  }
  const question = messages.findLast((message) => message.role === 'user');
  if (last === undefined || last.status === 'complete' || question === undefined) {
    throw conflict('Rien à réessayer.');
  }
  return {
    userMessageId: question.id,
    assistantMessageId: last.id,
    previous: {
      content: last.content,
      status: last.status,
      ...(last.activity === undefined ? {} : { activity: last.activity }),
    },
  };
}

export const messageRoutes: FastifyPluginCallback<MessageRoutesOptions> = (
  app,
  { db, llm, activeReplies, titles, actionWatchers, replySettings, photos },
  done,
) => {
  /**
   * What sending and retrying share: the conversation must exist and be free,
   * `prepareRows` runs under its lock, then the stream opens and the reply is
   * generated. Every refusal is a JSON error: the stream opens only once nothing
   * can be refused.
   */
  async function replyInConversation(
    request: FastifyRequest,
    reply: FastifyReply,
    conversationId: string,
    prepareRows: () => ReplyRows,
  ): Promise<void> {
    requireConversation(db, conversationId);
    const controller = activeReplies.start(conversationId);
    if (controller === undefined) {
      // A request that got past Fastify's own 503 while the app was closing.
      throw conflict(
        activeReplies.closed
          ? "Le serveur s'arrête. Réessaie dans un instant."
          : 'Une réponse est déjà en cours.',
      );
    }

    let rows: ReplyRows;
    let stream: SseStream;
    try {
      rows = prepareRows();
      stream = openSseStream(reply);
    } catch (error) {
      // Nothing else would release the lock: the reply has not started.
      activeReplies.finish(conversationId, controller);
      throw error;
    }

    // Tracked until it fully ends, title included: a shutdown waits for it.
    await activeReplies.track(
      streamAssistantReply({
        ...replySettings,
        ...rows,
        db,
        llm,
        activeReplies,
        titles,
        actionWatchers,
        controller,
        stream,
        log: request.log,
        conversationId,
        client: clientInfo(request),
        readPhoto: async (photoId) => {
          try {
            return await photos.read(photoId);
          } catch (error) {
            // The model gets the note; the log gets the code of the error alone, never a path.
            request.log.warn({ photoId, code: errorCode(error) }, 'photo file not read');
            return undefined;
          }
        },
      }),
    );
  }

  app.post('/conversations/:id/messages', async (request, reply) => {
    const conversationId = parseId(request.params);
    const body = createMessageRequestSchema.safeParse(request.body);
    if (!body.success) {
      throw invalidRequest(namesPhotos(request.body) ? INVALID_PHOTO_MESSAGE : INVALID_MESSAGE);
    }
    const { content, photos = [] } = body.data;
    await replyInConversation(request, reply, conversationId, () =>
      appendExchange(db, conversationId, content, photos),
    );
  });

  // The body is not read; one declared as JSON must still be valid JSON.
  app.post('/conversations/:id/messages/retry', async (request, reply) => {
    const conversationId = parseId(request.params);
    await replyInConversation(request, reply, conversationId, () => retryRows(db, conversationId));
  });

  done();
};
