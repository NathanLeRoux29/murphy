import {
  actionTurnRequestSchema,
  APP_VERSION_HEADER,
  clientInfoSchema,
  createMessageRequestSchema,
  DOCUMENT_EXPIRED_MESSAGE,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_MESSAGE_LENGTH,
  MAX_PHOTOS_PER_MESSAGE,
  PHOTO_EXPIRED_MESSAGE,
  PLATFORM_HEADER,
  trainingTurnRequestSchema,
  type ClientInfo,
  type Message,
} from '@murphy/shared';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { conflict, invalidRequest } from '../errors.js';
import type { LlmClient } from '../llm/client.js';
import type { ScannedPage } from '../llm/documents.js';
import { actionTurnPrompt } from '../llm/actionTurn.js';
import { briefingTurnPrompt } from '../llm/briefingTurn.js';
import { mailTurnPromptOf } from '../llm/mailTurn.js';
import { INVALID_TURN, trainingTurnPrompt } from '../llm/trainingTurn.js';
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
import { promptTurnState } from './promptTurns.js';

interface MessageRoutesOptions {
  db: Db;
  llm: LlmClient;
  activeReplies: ActiveReplies;
  titles: TitleGenerations;
  actionWatchers: ActionWatchers;
  replySettings: ReplySettings;
  /** Where the replies read the photos the model sees. */
  photos: Pick<Photos, 'read'>;
  /**
   * Where the replies read the images of the first pages of a scanned PDF (JPEG, in order, each
   * with its page), sent to the model as photos with the message that sent it. None by default:
   * the model is then told the scan cannot be read yet.
   */
  scannedPages?: (documentId: string) => Promise<readonly ScannedPage[]>;
}

/** The rows a reply works on, prepared under the conversation's lock. */
interface ReplyRows {
  /** Absent for a turn the app launched: no message of the owner. */
  userMessageId?: string;
  assistantMessageId: string;
  /** Set when the reply regenerates an existing row. */
  previous?: PreviousReply;
}

const ALREADY_ANSWERED = 'Murphy a déjà répondu.';
const INVALID_ACTION_TURN = 'La demande doit porter un actionId (uuid).';
const INVALID_MESSAGE = 'Le message doit contenir entre 1 et 20000 caractères.';
const INVALID_PHOTO_MESSAGE =
  `Le message doit contenir un texte de ${String(MAX_MESSAGE_LENGTH)} caractères au plus, ` +
  `de 1 à ${String(MAX_PHOTOS_PER_MESSAGE)} photos différentes, ou les deux.`;
const INVALID_ATTACHMENTS_MESSAGE =
  `Le message doit contenir un texte de ${String(MAX_MESSAGE_LENGTH)} caractères au plus, ` +
  `de 1 à ${String(MAX_ATTACHMENTS_PER_MESSAGE)} pièces jointes différentes (photos et ` +
  'documents), ou les deux.';

/** Whether the body of a message names a list of `key` that is not empty. */
function names(body: unknown, key: 'photos' | 'documents'): boolean {
  if (typeof body !== 'object' || body === null) return false;
  const list = (body as Record<string, unknown>)[key];
  return Array.isArray(list) && list.length > 0;
}

/**
 * The refusal of a message the schema refuses: that of the attachments when it names documents,
 * that of the photos when it names photos only, and that of a text otherwise, as before photos.
 */
function invalidMessage(body: unknown): string {
  if (names(body, 'documents')) return INVALID_ATTACHMENTS_MESSAGE;
  return names(body, 'photos') ? INVALID_PHOTO_MESSAGE : INVALID_MESSAGE;
}

/**
 * Saves the user message, its photos then its documents in the order given, and its reply row:
 * all or nothing. A photo or a document unknown or already taken is a French 400. A document's
 * place counts among all the attachments of the message, after the photos.
 */
function appendExchange(
  db: Db,
  conversationId: string,
  content: string,
  photoIds: readonly string[],
  documentIds: readonly string[],
): ReplyRows {
  return db.transaction(() => {
    const user = db.messages.append({ conversationId, role: 'user', content, status: 'complete' });
    for (const [position, photoId] of photoIds.entries()) {
      if (!db.photos.attach(photoId, user.id, position))
        throw invalidRequest(PHOTO_EXPIRED_MESSAGE);
    }
    for (const [index, documentId] of documentIds.entries()) {
      if (!db.documents.attach(documentId, user.id, photoIds.length + index)) {
        throw invalidRequest(DOCUMENT_EXPIRED_MESSAGE);
      }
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

/** What a reply that did not complete held, before it is regenerated in place. */
function previousOf(reply: Message & { status: PreviousReply['status'] }): PreviousReply {
  return {
    content: reply.content,
    status: reply.status,
    ...(reply.activity === undefined ? {} : { activity: reply.activity }),
  };
}

/**
 * The rows of a retry: the last reply when it did not complete, regenerated in
 * place, or a new reply row when the server stopped between saving the user
 * message and its reply. A reply to an instruction of the server (#333) is
 * regenerated on that instruction. Anything else is a French 409.
 */
function retryRows(db: Db, conversationId: string): ReplyRows {
  const messages = db.messages.list(conversationId);
  const last = messages.at(-1);
  if (last?.role === 'user') {
    return { userMessageId: last.id, assistantMessageId: appendReplyRow(db, conversationId).id };
  }
  if (last === undefined || last.status === 'complete') throw conflict('Rien à réessayer.');
  const previous = { ...previousOf({ ...last, status: last.status }) };
  if (db.messages.prompts(conversationId).has(last.id)) {
    return { assistantMessageId: last.id, previous };
  }
  const question = messages.findLast((message) => message.role === 'user');
  if (question === undefined) throw conflict('Rien à réessayer.');
  return { userMessageId: question.id, assistantMessageId: last.id, previous };
}

/**
 * The rows of a turn the app launched (#333): a new reply row that holds `prompt`, the
 * instruction of the server, and no message of the owner. The same instruction is never answered
 * twice in the conversation: its reply is regenerated in place when it is the last message and did
 * not complete, and the turn is refused otherwise (a French 409), whatever came after it
 * (`promptTurnState`).
 */
function turnRows(db: Db, conversationId: string, prompt: string): ReplyRows {
  const state = promptTurnState(db, conversationId, prompt);
  if (state.kind === 'regenerate') {
    return { assistantMessageId: state.reply.id, previous: previousOf(state.reply) };
  }
  if (state.kind === 'answered') throw conflict(ALREADY_ANSWERED);
  const reply = db.messages.append({
    conversationId,
    role: 'assistant',
    content: '',
    status: 'interrupted',
    prompt,
  });
  return { assistantMessageId: reply.id };
}

export const messageRoutes: FastifyPluginCallback<MessageRoutesOptions> = (
  app,
  { db, llm, activeReplies, titles, actionWatchers, replySettings, photos, scannedPages },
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
    /** The message was said aloud: the rules of a reply to be heard, for this turn alone. */
    spoken = false,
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
        spoken,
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
        // Without the images of the scans, the reply's own default: none.
        ...(scannedPages === undefined
          ? {}
          : {
              readScannedPages: async (documentId: string) => {
                try {
                  return await scannedPages(documentId);
                } catch (error) {
                  // The model gets the note that the scan cannot be read; the log, its code alone.
                  request.log.warn(
                    { documentId, code: errorCode(error) },
                    'scanned pages not read',
                  );
                  return [];
                }
              },
            }),
      }),
    );
  }

  app.post('/conversations/:id/messages', async (request, reply) => {
    const conversationId = parseId(request.params);
    const body = createMessageRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(invalidMessage(request.body));
    const { content, photos = [], documents = [], spoken = false } = body.data;
    await replyInConversation(
      request,
      reply,
      conversationId,
      () => appendExchange(db, conversationId, content, photos, documents),
      spoken,
    );
  });

  // A turn of Murphy the app launches (#333), in the conversation of a week of the training, or
  // of a session for the turn after it (#449).
  app.post('/conversations/:id/training-turn', async (request, reply) => {
    const conversationId = parseId(request.params);
    const turn = trainingTurnRequestSchema.safeParse(request.body);
    if (!turn.success) throw invalidRequest(INVALID_TURN);
    await replyInConversation(request, reply, conversationId, () =>
      turnRows(db, conversationId, trainingTurnPrompt(db, conversationId, turn.data)),
    );
  });

  // The morning briefing the app launches (#384), in the conversation of a day. The body is not
  // read: the day is the conversation's own.
  app.post('/conversations/:id/briefing-turn', async (request, reply) => {
    const conversationId = parseId(request.params);
    await replyInConversation(request, reply, conversationId, () =>
      turnRows(db, conversationId, briefingTurnPrompt(db, conversationId)),
    );
  });

  // The turn of a notification of important mails the app launches (#440), in the conversation
  // of its batch. The body is not read: the mails are the batch's own.
  app.post('/conversations/:id/mail-turn', async (request, reply) => {
    const conversationId = parseId(request.params);
    await replyInConversation(request, reply, conversationId, () =>
      turnRows(db, conversationId, mailTurnPromptOf(db, conversationId)),
    );
  });

  // The turn after a card of a tool of a service the app launches once it is decided (#499), in
  // the conversation of the card: Murphy tells what the service answered.
  app.post('/conversations/:id/action-turn', async (request, reply) => {
    const conversationId = parseId(request.params);
    const turn = actionTurnRequestSchema.safeParse(request.body);
    if (!turn.success) throw invalidRequest(INVALID_ACTION_TURN);
    await replyInConversation(request, reply, conversationId, () =>
      turnRows(db, conversationId, actionTurnPrompt(db, conversationId, turn.data.actionId)),
    );
  });

  // The body is not read; one declared as JSON must still be valid JSON.
  app.post('/conversations/:id/messages/retry', async (request, reply) => {
    const conversationId = parseId(request.params);
    await replyInConversation(request, reply, conversationId, () => retryRows(db, conversationId));
  });

  done();
};
