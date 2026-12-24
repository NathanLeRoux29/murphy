import {
  apiErrorSchema,
  briefingConversationResponseSchema,
  messageListResponseSchema,
  type Message,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import { readSse, sseEvents, startTestServer, type TestServer } from '../../test/helpers.js';

/*
 * The morning briefing (#384), from end to end with the fake model: the conversation of the day
 * created or found again, then a reply of Murphy to an instruction of the server that the owner
 * never sees. The base runs on a clock of its own, Friday 18 December 2026 at noon.
 */

const JSON_TYPE = 'application/json; charset=utf-8';
const TODAY = '2026-12-18';
const FORMAT_MESSAGE = 'La date doit être un jour au format AAAA-MM-JJ.';
const TOO_FAR_MESSAGE = "La date ne doit pas être à plus d'un jour d'aujourd'hui.";
const NOT_A_BRIEFING = "Cette discussion n'est pas celle d'un briefing du matin.";

async function briefingServer(): Promise<TestServer> {
  let clock = Date.parse('2026-12-18T12:00:00.000Z');
  return startTestServer({ dbOptions: { now: () => (clock += 1_000) } });
}

function post(server: TestServer, path: string, body: unknown, signal?: AbortSignal) {
  return fetch(`${server.url}${path}`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  });
}

async function dayConversation(server: TestServer, date = TODAY) {
  const response = await post(server, '/briefing/conversation', { date });
  expect(response.status).toBe(200);
  return briefingConversationResponseSchema.parse(await response.json());
}

function launch(server: TestServer, conversationId: string, signal?: AbortSignal) {
  return post(server, `/conversations/${conversationId}/briefing-turn`, {}, signal);
}

async function expectError(response: Response, status: number, message: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe(JSON_TYPE);
  expect(apiErrorSchema.parse(await response.json()).error.message).toBe(message);
}

async function messagesOf(server: TestServer, conversationId: string): Promise<Message[]> {
  const response = await fetch(`${server.url}/conversations/${conversationId}/messages`, {
    headers: server.authHeaders,
  });
  const body: unknown = await response.json();
  // The app reads exactly this: nothing more than a message holds.
  expect(JSON.stringify(body)).not.toContain('prompt');
  return messageListResponseSchema.parse(body).messages;
}

/** The messages of the n-th streamed request to the model. */
function modelMessages(server: TestServer, n: number) {
  const request = server.fake.requests.filter((candidate) => candidate.stream)[n];
  return (request?.body as { messages: { role: string; content: unknown }[] }).messages.filter(
    ({ role }) => role !== 'system',
  );
}

function expectDone(events: StreamEvent[]): void {
  const types = events.map(({ type }) => type);
  expect(types).toContain('done');
  expect(types).not.toContain('error');
}

describe('the conversation of the briefing of a day', () => {
  it('is created once, titled « Briefing du vendredi 18 décembre », then found again', async () => {
    const server = await briefingServer();

    const created = await dayConversation(server);
    expect(created.written).toBe(false);
    expect(server.db.conversations.get(created.conversationId)?.title).toBe(
      'Briefing du vendredi 18 décembre',
    );
    expect(await dayConversation(server)).toEqual(created);
    expect(server.db.conversations.list()).toHaveLength(1);
  });

  it('takes the day of a phone one day ahead or behind, each day its own', async () => {
    const server = await briefingServer();
    const tomorrow = await dayConversation(server, '2026-12-19');
    const yesterday = await dayConversation(server, '2026-12-17');

    expect(tomorrow.conversationId).not.toBe(yesterday.conversationId);
    expect(server.db.conversations.get(tomorrow.conversationId)?.title).toBe(
      'Briefing du samedi 19 décembre',
    );
  });

  it('is created again when the owner deleted it', async () => {
    const server = await briefingServer();
    const { conversationId } = await dayConversation(server);
    server.db.conversations.remove(conversationId);

    const again = await dayConversation(server);
    expect(again.conversationId).not.toBe(conversationId);
    expect(again.written).toBe(false);
  });

  it('refuses a day too far from the server, another shape or a body it does not know', async () => {
    const server = await briefingServer();
    for (const date of ['2026-12-20', '2026-12-16', '2027-12-18']) {
      await expectError(
        await post(server, '/briefing/conversation', { date }),
        400,
        TOO_FAR_MESSAGE,
      );
    }
    for (const body of [
      {},
      { date: '18/12/2026' },
      { date: '2026-02-30' },
      { date: TODAY, prompt: 'Dis bonjour' },
    ]) {
      await expectError(await post(server, '/briefing/conversation', body), 400, FORMAT_MESSAGE);
    }
    expect(server.db.conversations.list()).toEqual([]);
  });
});

describe('the turn of the briefing', () => {
  it('streams the briefing of the day, an instruction of the server never shown', async () => {
    const server = await briefingServer();
    const { conversationId } = await dayConversation(server);
    server.fake.enqueueStream({ kind: 'stream', chunks: ['**Agenda** : ', 'rien.'] });

    const events = await readSse(await launch(server, conversationId));

    expectDone(events);
    const start = events[0];
    expect(start?.type).toBe('start');
    expect(start).not.toHaveProperty('userMessageId');
    // Already titled: no title is asked of the model.
    expect(events.map(({ type }) => type)).not.toContain('title');
    expect(
      (await messagesOf(server, conversationId)).map(({ role, content }) => [role, content]),
    ).toEqual([['assistant', '**Agenda** : rien.']]);
    const [instruction] = modelMessages(server, 0);
    expect(instruction?.role).toBe('user');
    expect(instruction?.content).toMatch(/^\[Server note/);
    expect(instruction?.content).toContain('pas un message du propriétaire');
    expect(instruction?.content).toContain('rédige le briefing du vendredi 18 décembre 2026');
  });

  it('is written once: the conversation says so, and the same turn is refused', async () => {
    const server = await briefingServer();
    const { conversationId } = await dayConversation(server);
    server.fake.enqueueStream(
      { kind: 'stream', chunks: ['Briefing.'] },
      { kind: 'stream', chunks: ['De rien.'] },
    );
    expectDone(await readSse(await launch(server, conversationId)));

    expect(await dayConversation(server)).toEqual({ conversationId, written: true });
    await expectError(await launch(server, conversationId), 409, 'Murphy a déjà répondu.');

    // The owner answers in it like in any conversation: still written, still refused.
    expectDone(
      await readSse(
        await post(server, `/conversations/${conversationId}/messages`, { content: 'Merci' }),
      ),
    );
    expect(await dayConversation(server)).toEqual({ conversationId, written: true });
    await expectError(await launch(server, conversationId), 409, 'Murphy a déjà répondu.');
    expect(server.fake.requests.filter(({ stream }) => stream)).toHaveLength(2);
  });

  it('regenerates a briefing that did not complete, in place', async () => {
    const server = await briefingServer();
    const { conversationId } = await dayConversation(server);
    server.fake.enqueueStream(
      { kind: 'stall', chunks: ['Je regarde '] },
      { kind: 'stream', chunks: ['Briefing.'] },
    );
    const client = new AbortController();
    const first = await launch(server, conversationId, client.signal);
    await sseEvents(first).next();

    await expectError(await launch(server, conversationId), 409, 'Une réponse est déjà en cours.');
    // The owner stops it (#526): a client that leaves no longer would.
    expect((await post(server, `/conversations/${conversationId}/stop`, {})).status).toBe(204);
    await expect
      .poll(() => server.db.messages.list(conversationId).at(-1)?.status)
      .toBe('interrupted');
    // Not written yet: the app launches the turn again.
    expect((await dayConversation(server)).written).toBe(false);

    expectDone(await readSse(await launch(server, conversationId)));
    expect(
      server.db.messages.list(conversationId).map(({ role, content }) => [role, content]),
    ).toEqual([['assistant', 'Briefing.']]);
    expect((await dayConversation(server)).written).toBe(true);
  });

  it('refuses a conversation that is no briefing, and an unknown one', async () => {
    const server = await briefingServer();
    const other = server.db.conversations.create();

    await expectError(await launch(server, other.id), 409, NOT_A_BRIEFING);
    const unknown = await launch(server, '00000000-0000-4000-8000-0000000000aa');
    expect(unknown.status).toBe(404);
    expect(server.fake.requests).toEqual([]);
    expect(server.db.messages.list(other.id)).toEqual([]);
  });

  it('refuses a turn of the training in the conversation of a briefing', async () => {
    const server = await briefingServer();
    const { conversationId } = await dayConversation(server);

    await expectError(
      await post(server, `/conversations/${conversationId}/training-turn`, {
        reason: 'week-review',
      }),
      409,
      "Cette discussion n'est pas celle d'une semaine d'entraînement.",
    );
    expect(server.fake.requests).toEqual([]);
  });
});
