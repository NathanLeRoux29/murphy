import {
  apiErrorSchema,
  MAX_MEMORY_FACTS,
  memoryFactSchema,
  memoryListResponseSchema,
  messageListResponseSchema,
  undoMemoryEventResponseSchema,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import type { Db } from '../db/client.js';
import { buildTestApp } from '../../test/helpers.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

const INVALID_TEXT = 'Le fait doit tenir sur une ligne, entre 1 et 120 caractères.';
const SECRET =
  "Ce fait ressemble à un mot de passe, un code, un numéro de carte ou une clé : il n'est pas enregistré.";
const CHANGED = "Ce fait a changé depuis : l'annulation n'est plus possible.";

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

/** A conversation titled `title` with one reply of Murphy. */
function seedReply(db: Db, title = 'Vacances') {
  const conversation = db.conversations.create();
  db.conversations.rename(conversation.id, title);
  const message = db.messages.append({
    conversationId: conversation.id,
    role: 'assistant',
    content: 'Noté.',
    status: 'complete',
  });
  return { conversationId: conversation.id, messageId: message.id };
}

function fill(db: Db, count: number): void {
  for (let index = 0; index < count; index += 1) db.memory.add(`Fait ${String(index)}`);
}

describe('memory routes', () => {
  it('rejects every route without the access code', async () => {
    const { app } = await buildTestApp();
    const routes = [
      ['GET', '/memory'],
      ['POST', '/memory'],
      ['DELETE', '/memory'],
      ['PATCH', `/memory/${UNKNOWN_ID}`],
      ['DELETE', `/memory/${UNKNOWN_ID}`],
      ['POST', `/memory/events/${UNKNOWN_ID}/undo`],
    ] as const;
    for (const [method, url] of routes) {
      const response = await app.inject({ method, url });
      expect(response.statusCode).toBe(401);
      expectError(response.json(), 'unauthorized', "Code d'accès incorrect.");
    }
  });

  describe('GET /memory', () => {
    it('returns an empty card at first', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({ method: 'GET', url: '/memory', headers: authHeaders });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ facts: [] });
    });

    it('returns the card, most recent first, with the title of each conversation of origin', async () => {
      let clock = 1_000;
      const { app, db, authHeaders } = await buildTestApp({
        dbOptions: { now: () => (clock += 10) },
      });
      const { messageId } = seedReply(db, 'Vacances');
      const { fact: learned } = db.memory.remember({
        messageId,
        text: 'Part en juillet',
        origin: 'said',
      });
      const gone = seedReply(db, 'Effacée');
      const { fact: orphan } = db.memory.remember({
        messageId: gone.messageId,
        text: 'Aime le far',
        origin: 'inferred',
      });
      db.conversations.remove(gone.conversationId);
      const added = db.memory.add('Habite à Annecy');

      const response = await app.inject({ method: 'GET', url: '/memory', headers: authHeaders });
      const { facts } = memoryListResponseSchema.parse(response.json());
      expect(facts).toEqual([
        added,
        { ...orphan, conversationId: null, conversationTitle: null },
        learned,
      ]);
      expect(learned.conversationTitle).toBe('Vacances');
    });
  });

  describe('POST /memory', () => {
    it('adds a fact by hand (201), trimmed and `manual`', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'POST',
        url: '/memory',
        headers: authHeaders,
        payload: { text: '  Habite à Annecy ' },
      });
      expect(response.statusCode).toBe(201);
      const fact = memoryFactSchema.parse(response.json());
      expect(fact).toMatchObject({
        text: 'Habite à Annecy',
        origin: 'manual',
        conversationId: null,
        conversationTitle: null,
      });
      expect(db.memory.list()).toEqual([fact]);
    });

    it.each([
      ['empty', { text: ' ' }],
      ['too long', { text: 'x'.repeat(121) }],
      ['on two lines', { text: 'Habite\nà Annecy' }],
      ['not a string', { text: 3 }],
      ['missing', {}],
    ])('refuses a text %s (400)', async (_name, payload) => {
      const { app, db, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'POST',
        url: '/memory',
        headers: authHeaders,
        payload,
      });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', INVALID_TEXT);
      expect(db.memory.count()).toBe(0);
    });

    it('refuses a request without a body (400)', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({ method: 'POST', url: '/memory', headers: authHeaders });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', INVALID_TEXT);
    });

    it('refuses a secret (400)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'POST',
        url: '/memory',
        headers: authHeaders,
        payload: { text: 'Ma carte : 4111 1111 1111 1111' },
      });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', SECRET);
      expect(db.memory.count()).toBe(0);
    });

    it('refuses a fact once the card is full (409)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      fill(db, MAX_MEMORY_FACTS);
      const response = await app.inject({
        method: 'POST',
        url: '/memory',
        headers: authHeaders,
        payload: { text: 'Un de trop' },
      });
      expect(response.statusCode).toBe(409);
      expectError(
        response.json(),
        'conflict',
        "Ta fiche est pleine. Pour ajouter un fait à la main, supprime d'abord un fait.",
      );
      expect(db.memory.count()).toBe(MAX_MEMORY_FACTS);
    });
  });

  describe('PATCH /memory/:id', () => {
    it('corrects a fact Murphy inferred, which becomes `said`', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const { messageId } = seedReply(db);
      const { fact } = db.memory.remember({ messageId, text: 'Habite à Lyon', origin: 'inferred' });
      const response = await app.inject({
        method: 'PATCH',
        url: `/memory/${fact.id}`,
        headers: authHeaders,
        payload: { text: 'Habite à Annecy' },
      });
      expect(response.statusCode).toBe(200);
      const corrected = memoryFactSchema.parse(response.json());
      expect(corrected).toMatchObject({
        id: fact.id,
        text: 'Habite à Annecy',
        origin: 'said',
        conversationId: fact.conversationId,
        conversationTitle: 'Vacances',
      });
      expect(db.memory.get(fact.id)).toEqual(corrected);
    });

    it('keeps a fact added by hand `manual`', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const fact = db.memory.add('Préfère le tutoiement');
      const response = await app.inject({
        method: 'PATCH',
        url: `/memory/${fact.id}`,
        headers: authHeaders,
        payload: { text: 'Préfère le vouvoiement' },
      });
      expect(response.statusCode).toBe(200);
      expect(memoryFactSchema.parse(response.json())).toMatchObject({
        id: fact.id,
        text: 'Préfère le vouvoiement',
        origin: 'manual',
        conversationId: null,
      });
    });

    it('refuses an unknown fact (404)', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'PATCH',
        url: `/memory/${UNKNOWN_ID}`,
        headers: authHeaders,
        payload: { text: 'Habite à Annecy' },
      });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', 'Fait introuvable.');
    });

    it('refuses an invalid identifier (400)', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'PATCH',
        url: '/memory/nope',
        headers: authHeaders,
        payload: { text: 'Habite à Annecy' },
      });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', 'Identifiant de fait invalide.');
    });

    it.each([
      ['an invalid text', { text: '' }, INVALID_TEXT],
      ['a secret', { text: 'Code : 1234' }, SECRET],
    ])('refuses %s (400), leaving the fact as it was', async (_name, payload, message) => {
      const { app, db, authHeaders } = await buildTestApp();
      const fact = db.memory.add('Habite à Annecy');
      const response = await app.inject({
        method: 'PATCH',
        url: `/memory/${fact.id}`,
        headers: authHeaders,
        payload,
      });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', message);
      expect(db.memory.get(fact.id)).toEqual(fact);
    });
  });

  describe('DELETE /memory/:id and DELETE /memory', () => {
    it('removes one fact (204), then answers 404', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const kept = db.memory.add('Gardé');
      const removed = db.memory.add('Supprimé');
      const response = await app.inject({
        method: 'DELETE',
        url: `/memory/${removed.id}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect(db.memory.list()).toEqual([kept]);
      const again = await app.inject({
        method: 'DELETE',
        url: `/memory/${removed.id}`,
        headers: authHeaders,
      });
      expect(again.statusCode).toBe(404);
      expectError(again.json(), 'not_found', 'Fait introuvable.');
    });

    it('removes with a fact the memory lines that name it: they can no longer be undone', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const { conversationId, messageId } = seedReply(db);
      const { fact, event } = db.memory.remember({ messageId, text: 'Retenu', origin: 'said' });
      await app.inject({ method: 'DELETE', url: `/memory/${fact.id}`, headers: authHeaders });
      expect(db.messages.list(conversationId)[0]?.memory).toBeUndefined();
      const undo = await app.inject({
        method: 'POST',
        url: `/memory/events/${event.id}/undo`,
        headers: authHeaders,
      });
      expect(undo.statusCode).toBe(404);
      expectError(undo.json(), 'not_found', 'Événement introuvable.');
    });

    it('answers 404 for a fact already forgotten, keeping its memory line', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const { conversationId, messageId } = seedReply(db);
      const fact = db.memory.add('Oublié');
      const { event } = db.memory.forget({ messageId, factId: fact.id });
      const response = await app.inject({
        method: 'DELETE',
        url: `/memory/${fact.id}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(404);
      expect(db.messages.list(conversationId)[0]?.memory).toEqual([event]);
    });

    it('refuses an invalid identifier (400)', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'DELETE',
        url: '/memory/nope',
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', 'Identifiant de fait invalide.');
    });

    it('empties the card and the memory lines (204), keeping the conversations', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const { conversationId, messageId } = seedReply(db);
      const { event } = db.memory.remember({ messageId, text: 'Retenu', origin: 'said' });
      db.memory.add('Ajouté');
      const response = await app.inject({ method: 'DELETE', url: '/memory', headers: authHeaders });
      expect(response.statusCode).toBe(204);
      expect(db.memory.count()).toBe(0);
      expect(db.conversations.get(conversationId)).toBeDefined();
      const messages = await app.inject({
        method: 'GET',
        url: `/conversations/${conversationId}/messages`,
        headers: authHeaders,
      });
      const listed = messageListResponseSchema.parse(messages.json()).messages;
      expect(listed).toHaveLength(1);
      expect(listed[0]?.memory).toBeUndefined();
      const undo = await app.inject({
        method: 'POST',
        url: `/memory/events/${event.id}/undo`,
        headers: authHeaders,
      });
      expect(undo.statusCode).toBe(404);
    });
  });

  describe('POST /memory/events/:id/undo', () => {
    async function undo(app: Awaited<ReturnType<typeof buildTestApp>>, eventId: string) {
      return app.app.inject({
        method: 'POST',
        url: `/memory/events/${eventId}/undo`,
        headers: app.authHeaders,
      });
    }

    it('undoes an event and returns it, now undone', async () => {
      const test = await buildTestApp();
      const { messageId } = seedReply(test.db);
      const { fact, event } = test.db.memory.remember({
        messageId,
        text: 'Retenu',
        origin: 'said',
      });
      const response = await undo(test, event.id);
      expect(response.statusCode).toBe(200);
      expect(undoMemoryEventResponseSchema.parse(response.json())).toEqual({
        events: [{ ...event, undone: true }],
      });
      expect(test.db.memory.get(fact.id)).toBeUndefined();
    });

    it('undoes a replacement by an exchange, returning both events', async () => {
      const test = await buildTestApp();
      const { messageId } = seedReply(test.db);
      const old = test.db.memory.add('Ancien');
      fill(test.db, MAX_MEMORY_FACTS - 1);
      const { events } = test.db.memory.replace({
        messageId,
        factId: old.id,
        text: 'Nouveau',
        origin: 'said',
      });
      const response = await undo(test, events[0].id);
      expect(response.statusCode).toBe(200);
      expect(undoMemoryEventResponseSchema.parse(response.json()).events).toEqual(
        events.map((event) => ({ ...event, undone: true })),
      );
      expect(test.db.memory.get(old.id)).toMatchObject({
        text: 'Ancien',
        createdAt: old.createdAt,
      });
    });

    it('refuses an event whose fact changed since (409)', async () => {
      const test = await buildTestApp();
      const { messageId } = seedReply(test.db);
      const { fact, event } = test.db.memory.remember({
        messageId,
        text: 'Retenu',
        origin: 'said',
      });
      test.db.memory.correct(fact.id, 'Corrigé');
      const response = await undo(test, event.id);
      expect(response.statusCode).toBe(409);
      expectError(response.json(), 'conflict', CHANGED);
    });

    it('refuses to put a forgotten fact back into a full card (409)', async () => {
      const test = await buildTestApp();
      const { messageId } = seedReply(test.db);
      const fact = test.db.memory.add('Oublié');
      const { event } = test.db.memory.forget({ messageId, factId: fact.id });
      fill(test.db, MAX_MEMORY_FACTS);
      const response = await undo(test, event.id);
      expect(response.statusCode).toBe(409);
      expectError(
        response.json(),
        'conflict',
        "Ta fiche est pleine : supprime d'abord un fait pour remettre celui-ci.",
      );
    });

    it('refuses an event already undone (409)', async () => {
      const test = await buildTestApp();
      const { messageId } = seedReply(test.db);
      const { event } = test.db.memory.remember({ messageId, text: 'Retenu', origin: 'said' });
      await undo(test, event.id);
      const response = await undo(test, event.id);
      expect(response.statusCode).toBe(409);
      expectError(response.json(), 'conflict', 'Déjà annulé.');
    });

    it('refuses an unknown event (404) or an invalid identifier (400)', async () => {
      const test = await buildTestApp();
      const unknown = await undo(test, UNKNOWN_ID);
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', 'Événement introuvable.');
      const invalid = await undo(test, 'nope');
      expect(invalid.statusCode).toBe(400);
      expectError(invalid.json(), 'invalid_request', "Identifiant d'événement invalide.");
    });
  });

  it('returns the memory line of each reply with the messages', async () => {
    const { app, db, authHeaders } = await buildTestApp();
    const { conversationId, messageId } = seedReply(db);
    const { event } = db.memory.remember({ messageId, text: 'Habite à Annecy', origin: 'said' });
    db.memory.undo(event.id);
    const response = await app.inject({
      method: 'GET',
      url: `/conversations/${conversationId}/messages`,
      headers: authHeaders,
    });
    const { messages } = messageListResponseSchema.parse(response.json());
    expect(messages[0]?.memory).toEqual([{ ...event, undone: true }]);
  });
});
