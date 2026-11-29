import {
  apiErrorSchema,
  conversationListResponseSchema,
  conversationSchema,
  messageListResponseSchema,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

describe('conversation routes', () => {
  it('creates a conversation (201) that then appears in the list', async () => {
    const { app, authHeaders } = await buildTestApp();
    const created = await app.inject({
      method: 'POST',
      url: '/conversations',
      headers: authHeaders,
    });
    expect(created.statusCode).toBe(201);
    const conversation = conversationSchema.parse(created.json());
    expect(conversation.title).toBeNull();

    const list = await app.inject({ method: 'GET', url: '/conversations', headers: authHeaders });
    expect(list.statusCode).toBe(200);
    expect(conversationListResponseSchema.parse(list.json()).conversations).toEqual([conversation]);
  });

  it('accepts an empty body sent with a JSON content type', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'POST',
      url: '/conversations',
      headers: { ...authHeaders, 'content-type': 'application/json' },
    });
    expect(response.statusCode).toBe(201);
    const withBraces = await app.inject({
      method: 'POST',
      url: '/conversations',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(withBraces.statusCode).toBe(201);
  });

  it('rejects an invalid JSON body on creation with the French envelope', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'POST',
      url: '/conversations',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      payload: '{nope',
    });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', 'Requête invalide.');
  });

  it('lists conversations by updatedAt, most recent first', async () => {
    let clock = 1_000;
    const { app, db, authHeaders } = await buildTestApp({ dbOptions: { now: () => clock } });
    const first = db.conversations.create();
    clock = 2_000;
    const second = db.conversations.create();
    clock = 3_000;
    db.conversations.rename(first.id, 'Touched last');

    const list = await app.inject({ method: 'GET', url: '/conversations', headers: authHeaders });
    const ids = conversationListResponseSchema.parse(list.json()).conversations.map((c) => c.id);
    expect(ids).toEqual([first.id, second.id]);
  });

  it('renames a conversation and trims the title', async () => {
    const { app, db, authHeaders } = await buildTestApp();
    const { id } = db.conversations.create();
    const response = await app.inject({
      method: 'PATCH',
      url: `/conversations/${id}`,
      headers: authHeaders,
      payload: { title: '  Mon titre  ' },
    });
    expect(response.statusCode).toBe(200);
    expect(conversationSchema.parse(response.json()).title).toBe('Mon titre');
    expect(db.conversations.get(id)?.title).toBe('Mon titre');
  });

  it.each([
    { name: 'empty', payload: { title: '' } },
    { name: 'blank', payload: { title: '   ' } },
    { name: 'too long', payload: { title: 'x'.repeat(121) } },
    { name: 'not a string', payload: { title: 3 } },
    { name: 'missing', payload: {} },
  ])('rejects a $name title with the French message', async ({ payload }) => {
    const { app, db, authHeaders } = await buildTestApp();
    const { id } = db.conversations.create();
    const response = await app.inject({
      method: 'PATCH',
      url: `/conversations/${id}`,
      headers: authHeaders,
      payload,
    });
    expect(response.statusCode).toBe(400);
    expectError(
      response.json(),
      'invalid_request',
      'Le titre doit contenir entre 1 et 120 caractères.',
    );
    expect(db.conversations.get(id)?.title).toBeNull();
  });

  it.each([
    '{"__proto__":{"x":1},"title":"a"}',
    '{"constructor":{"prototype":{"x":1}},"title":"a"}',
  ])('rejects poisoned JSON %s', async (payload) => {
    const { app, db, authHeaders } = await buildTestApp();
    const { id } = db.conversations.create();
    const response = await app.inject({
      method: 'PATCH',
      url: `/conversations/${id}`,
      headers: { ...authHeaders, 'content-type': 'application/json' },
      payload,
    });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', 'Requête invalide.');
  });

  it.each([
    ['braces', '{00000000-0000-4000-8000-000000000001}'],
    ['no dashes', '00000000000040008000000000000001'],
    ['urn prefix', 'urn:uuid:00000000-0000-4000-8000-000000000001'],
  ])('rejects an identifier with %s', async (_name, id) => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'DELETE',
      url: `/conversations/${encodeURIComponent(id)}`,
      headers: authHeaders,
    });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', 'Identifiant de conversation invalide.');
  });

  it('rejects a PATCH without a body with the title message', async () => {
    const { app, db, authHeaders } = await buildTestApp();
    const { id } = db.conversations.create();
    const response = await app.inject({
      method: 'PATCH',
      url: `/conversations/${id}`,
      headers: authHeaders,
    });
    expect(response.statusCode).toBe(400);
    expectError(
      response.json(),
      'invalid_request',
      'Le titre doit contenir entre 1 et 120 caractères.',
    );
  });

  it('answers 404 for an unknown conversation', async () => {
    const { app, authHeaders } = await buildTestApp();
    const calls = [
      { method: 'PATCH' as const, url: `/conversations/${UNKNOWN_ID}`, payload: { title: 'x' } },
      { method: 'DELETE' as const, url: `/conversations/${UNKNOWN_ID}` },
      { method: 'GET' as const, url: `/conversations/${UNKNOWN_ID}/messages` },
    ];
    for (const call of calls) {
      const response = await app.inject({ ...call, headers: authHeaders });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', 'Conversation introuvable.');
    }
  });

  it('answers 400 for a malformed identifier', async () => {
    const { app, authHeaders } = await buildTestApp();
    const calls = [
      { method: 'PATCH' as const, url: '/conversations/not-a-uuid', payload: { title: 'x' } },
      { method: 'DELETE' as const, url: '/conversations/not-a-uuid' },
      { method: 'GET' as const, url: '/conversations/not-a-uuid/messages' },
    ];
    for (const call of calls) {
      const response = await app.inject({ ...call, headers: authHeaders });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', 'Identifiant de conversation invalide.');
    }
  });

  it('checks the identifier before the body', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'PATCH',
      url: '/conversations/not-a-uuid',
      headers: authHeaders,
      payload: { title: '' },
    });
    expectError(response.json(), 'invalid_request', 'Identifiant de conversation invalide.');
  });

  it('deletes a conversation (204) together with its messages', async () => {
    const { app, db, authHeaders } = await buildTestApp();
    const { id } = db.conversations.create();
    const other = db.conversations.create();
    db.messages.append({ conversationId: id, role: 'user', content: 'hi', status: 'complete' });
    db.messages.append({
      conversationId: other.id,
      role: 'user',
      content: 'yo',
      status: 'complete',
    });

    const response = await app.inject({
      method: 'DELETE',
      url: `/conversations/${id}`,
      headers: authHeaders,
    });
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');

    const list = await app.inject({ method: 'GET', url: '/conversations', headers: authHeaders });
    expect(
      conversationListResponseSchema.parse(list.json()).conversations.map((c) => c.id),
    ).toEqual([other.id]);
    expect(db.messages.list(id)).toEqual([]);
    expect(db.messages.list(other.id)).toHaveLength(1);
  });

  it('lists the messages in order', async () => {
    const { app, db, authHeaders } = await buildTestApp();
    const { id } = db.conversations.create();
    db.messages.append({ conversationId: id, role: 'user', content: 'one', status: 'complete' });
    db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: 'two',
      status: 'complete',
    });
    db.messages.append({ conversationId: id, role: 'user', content: 'three', status: 'complete' });

    const response = await app.inject({
      method: 'GET',
      url: `/conversations/${id}/messages`,
      headers: authHeaders,
    });
    expect(response.statusCode).toBe(200);
    const { messages } = messageListResponseSchema.parse(response.json());
    expect(messages.map((m) => m.content)).toEqual(['one', 'two', 'three']);
  });

  it('returns an empty list for a conversation without messages', async () => {
    const { app, db, authHeaders } = await buildTestApp();
    const { id } = db.conversations.create();
    const response = await app.inject({
      method: 'GET',
      url: `/conversations/${id}/messages`,
      headers: authHeaders,
    });
    expect(messageListResponseSchema.parse(response.json()).messages).toEqual([]);
  });

  it('returns no key beyond the shared schemas', async () => {
    const { app, db, authHeaders } = await buildTestApp();
    const created = await app.inject({
      method: 'POST',
      url: '/conversations',
      headers: authHeaders,
    });
    const conversation = conversationSchema.parse(created.json());
    db.messages.append({
      conversationId: conversation.id,
      role: 'user',
      content: 'hi',
      status: 'complete',
    });
    const list = await app.inject({ method: 'GET', url: '/conversations', headers: authHeaders });
    const patched = await app.inject({
      method: 'PATCH',
      url: `/conversations/${conversation.id}`,
      headers: authHeaders,
      payload: { title: 'T' },
    });
    const messages = await app.inject({
      method: 'GET',
      url: `/conversations/${conversation.id}/messages`,
      headers: authHeaders,
    });
    expect(created.json()).toEqual(conversationSchema.parse(created.json()));
    expect(list.json()).toEqual(conversationListResponseSchema.parse(list.json()));
    expect(patched.json()).toEqual(conversationSchema.parse(patched.json()));
    expect(messages.json()).toEqual(messageListResponseSchema.parse(messages.json()));
  });
});
