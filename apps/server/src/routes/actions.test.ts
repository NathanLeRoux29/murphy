import {
  apiErrorSchema,
  messageListResponseSchema,
  type Message,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it, vi } from 'vitest';
import { sseEvents, startTestServer, type TestServer } from '../../test/helpers.js';
import { manualTimers } from '../../test/timers.js';
import { testWriteTool, type TestWriteTool } from '../../test/writeTool.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const JSON_TYPE = 'application/json; charset=utf-8';
const NOTHING_TO_DECIDE = "Aucune action n'attend cette décision.";
const INVALID_DECISION = 'La décision doit être approved : true ou false.';
const NOTE_CALL = { id: 'call_note', name: 'note', arguments: '{"text":"rendez-vous mardi"}' };
const CARD = { title: 'Noter', detail: 'Noter « rendez-vous mardi »' };

async function expectError(
  response: Response,
  status: number,
  code: string,
  message: string,
): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe(JSON_TYPE);
  expect(apiErrorSchema.parse(await response.json()).error).toEqual({ code, message });
}

function decide(
  server: TestServer,
  conversationId: string,
  actionId: string,
  body: unknown,
  headers: Record<string, string> = server.authHeaders,
): Promise<Response> {
  return fetch(`${server.url}/conversations/${conversationId}/actions/${actionId}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function getMessages(server: TestServer, conversationId: string): Promise<Message[]> {
  const response = await fetch(`${server.url}/conversations/${conversationId}/messages`, {
    headers: server.authHeaders,
  });
  return messageListResponseSchema.parse(await response.json()).messages;
}

/** The events of a stream, read one by one: `until` reads up to the first event of a type. */
function reader(response: Response) {
  const events = sseEvents(response);
  const seen: StreamEvent[] = [];
  return {
    seen,
    async until(type: StreamEvent['type']): Promise<StreamEvent> {
      for (;;) {
        const next = await events.next();
        if (next.done === true) throw new Error(`the stream ended before ${type}`);
        seen.push(next.value);
        if (next.value.type === type) return next.value;
      }
    },
    /** Reads to the end; returns the events after those already seen. */
    async rest(): Promise<StreamEvent[]> {
      const rest: StreamEvent[] = [];
      for await (const event of events) rest.push(event);
      seen.push(...rest);
      return rest;
    },
  };
}

/**
 * The server with the write tool of the tests; the model calls it, then answers `answer`. The
 * reply is read up to the card: `actionId` is the one to decide.
 */
async function proposeNote(
  options: Parameters<typeof startTestServer>[0] = {},
  answer = ['C’est noté.'],
  signal?: AbortSignal,
) {
  const note: TestWriteTool = testWriteTool();
  const server = await startTestServer({ ...options, extraTools: [note.definition] });
  server.fake.enqueueStream(
    { kind: 'toolCalls', chunks: ['Je le note. '], calls: [NOTE_CALL] },
    { kind: 'stream', chunks: answer },
  );
  const { id } = server.db.conversations.create();
  const response = await fetch(`${server.url}/conversations/${id}/messages`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'Note mon rendez-vous de mardi.' }),
    ...(signal === undefined ? {} : { signal }),
  });
  const stream = reader(response);
  const proposed = await stream.until('action-proposed');
  const { actionId } = proposed as { actionId: string };
  return { server, note, id, stream, proposed, actionId };
}

/** The model's request after the call: what it learnt of the tool's result. */
function toolResultSent(server: TestServer): unknown {
  const body = server.fake.requests[1]?.body as { messages: { role: string; content: unknown }[] };
  return body.messages.find((message) => message.role === 'tool')?.content;
}

function card(actionId: string, state: string) {
  return { kind: 'action', actionId, ...CARD, state };
}

describe('POST /conversations/:id/actions/:actionId', () => {
  it('proposes the action and runs nothing while the owner has not decided', async () => {
    const { server, note, id, stream, proposed, actionId } = await proposeNote();

    expect(stream.seen.map((event) => event.type)).toEqual(['start', 'delta', 'action-proposed']);
    expect(proposed).toEqual({ type: 'action-proposed', actionId, ...CARD });
    expect(actionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(note.notes).toEqual([]);
    expect(server.fake.requests).toHaveLength(1);
    // Read back meanwhile, the card waits for the owner.
    const [, reply] = await getMessages(server, id);
    expect(reply?.activity).toEqual([card(actionId, 'pending')]);

    expect((await decide(server, id, actionId, { approved: false })).status).toBe(204);
    await stream.rest();
  });

  it('runs the tool once the owner approved, once, and the reply completes', async () => {
    const { server, note, id, stream, actionId } = await proposeNote();

    const response = await decide(server, id, actionId, { approved: true });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    const rest = await stream.rest();

    const types = rest.filter((event) => event.type !== 'title').map((event) => event.type);
    expect(types).toEqual(['action-decided', 'tool-start', 'tool-result', 'delta', 'done']);
    expect(rest[0]).toEqual({ type: 'action-decided', actionId, approved: true });
    expect(rest[1]).toMatchObject({ label: 'note « rendez-vous mardi »' });
    expect(note.notes).toEqual(['rendez-vous mardi']);
    expect(toolResultSent(server)).toBe(JSON.stringify({ ok: true, value: 'noted' }));
    const [, reply] = await getMessages(server, id);
    expect(reply).toMatchObject({
      content: 'Je le note. C’est noté.',
      status: 'complete',
      activity: [
        card(actionId, 'approved'),
        { label: 'a noté « rendez-vous mardi »', state: 'done' },
      ],
    });

    // Already decided: refused, without any effect.
    await expectError(
      await decide(server, id, actionId, { approved: true }),
      409,
      'conflict',
      NOTHING_TO_DECIDE,
    );
    expect(note.notes).toEqual(['rendez-vous mardi']);
  });

  it('never runs a refused tool: the model learns it and the reply completes', async () => {
    const { server, note, id, stream, actionId } = await proposeNote({}, ['D’accord, rien noté.']);

    expect((await decide(server, id, actionId, { approved: false })).status).toBe(204);
    const rest = await stream.rest();

    const types = rest.filter((event) => event.type !== 'title').map((event) => event.type);
    expect(types).toEqual(['action-decided', 'delta', 'done']);
    expect(rest[0]).toEqual({ type: 'action-decided', actionId, approved: false });
    expect(note.notes).toEqual([]);
    expect(toolResultSent(server)).toBe(
      JSON.stringify({ ok: false, error: 'Refused by the user' }),
    );
    const [, reply] = await getMessages(server, id);
    expect(reply).toMatchObject({
      content: 'Je le note. D’accord, rien noté.',
      status: 'complete',
      activity: [card(actionId, 'refused')],
    });
  });

  it('lets exactly one of two decisions sent at once win', async () => {
    const { server, note, id, stream, actionId } = await proposeNote();

    const [approving, refusing] = await Promise.all([
      decide(server, id, actionId, { approved: true }),
      decide(server, id, actionId, { approved: false }),
    ]);
    const responses = [approving, refusing];
    expect(responses.map((response) => response.status).sort()).toEqual([204, 409]);
    await stream.rest();
    // Whichever won, the tool ran at most once, and the card says which.
    const [, reply] = await getMessages(server, id);
    const won = approving.status === 204 ? 'approved' : 'refused';
    expect(reply?.activity?.[0]).toEqual(card(actionId, won));
    expect(note.notes).toHaveLength(won === 'approved' ? 1 : 0);
  });

  it('answers 409 to an unknown action, and to the action of another conversation, without effect', async () => {
    const { server, note, id, stream, actionId } = await proposeNote();
    const other = server.db.conversations.create();

    await expectError(
      await decide(server, id, UNKNOWN_ID, { approved: true }),
      409,
      'conflict',
      NOTHING_TO_DECIDE,
    );
    await expectError(
      await decide(server, other.id, actionId, { approved: true }),
      409,
      'conflict',
      NOTHING_TO_DECIDE,
    );
    expect(note.notes).toEqual([]);

    // The card still waits for its own conversation's decision.
    expect((await decide(server, id, actionId, { approved: true })).status).toBe(204);
    await stream.rest();
    expect(note.notes).toEqual(['rendez-vous mardi']);
  });

  it('cancels the card and runs nothing when the client leaves while the owner decides', async () => {
    const client = new AbortController();
    const { server, note, id, actionId } = await proposeNote({}, undefined, client.signal);

    client.abort();
    await vi.waitFor(() => {
      expect(server.db.messages.list(id)[1]?.activity).toEqual([card(actionId, 'cancelled')]);
    });

    expect(server.db.messages.list(id)[1]).toMatchObject({
      content: 'Je le note. ',
      status: 'interrupted',
    });
    await expectError(
      await decide(server, id, actionId, { approved: true }),
      409,
      'conflict',
      NOTHING_TO_DECIDE,
    );
    expect(note.notes).toEqual([]);
    expect(server.fake.requests).toHaveLength(1);
  });

  it('closes the card as refused for the client when the conversation is deleted while the owner decides', async () => {
    const { server, note, id, stream, actionId } = await proposeNote();

    const deleted = await fetch(`${server.url}/conversations/${id}`, {
      method: 'DELETE',
      headers: server.authHeaders,
    });
    expect(deleted.status).toBe(204);

    expect(await stream.rest()).toEqual([{ type: 'action-decided', actionId, approved: false }]);
    // The conversation is gone: so is the action.
    await expectError(
      await decide(server, id, actionId, { approved: true }),
      404,
      'not_found',
      'Conversation introuvable.',
    );
    expect(note.notes).toEqual([]);
  });

  it('cancels the card and runs nothing when the server shuts down while the owner decides', async () => {
    const { server, note, id, stream, actionId } = await proposeNote();

    await server.app.close();
    // The server cuts the connections as it closes: the card is closed by the saved reply.
    await stream.rest().catch(() => undefined);

    expect(server.db.messages.list(id)[1]).toMatchObject({
      content: 'Je le note. ',
      status: 'interrupted',
      activity: [card(actionId, 'cancelled')],
    });
    expect(note.notes).toEqual([]);
    expect(server.fake.requests).toHaveLength(1);
  });

  it('gives up on the owner after the decision delay: refused, and the reply completes', async () => {
    const timers = manualTimers();
    const { server, note, id, stream, actionId } = await proposeNote({
      timers,
      options: { decisionTimeoutMs: 1_000 },
    });

    timers.advance(999);
    expect(note.notes).toEqual([]);
    timers.advance(1);
    const rest = await stream.rest();

    expect(rest[0]).toEqual({ type: 'action-decided', actionId, approved: false });
    expect(rest.map((event) => event.type)).toContain('done');
    expect(note.notes).toEqual([]);
    await expectError(
      await decide(server, id, actionId, { approved: true }),
      409,
      'conflict',
      NOTHING_TO_DECIDE,
    );
  });

  it.each([
    { waitedMs: 10 * 60_000 - 1, status: 204, notes: ['rendez-vous mardi'] },
    { waitedMs: 10 * 60_000, status: 409, notes: [] },
  ])(
    'waits 10 minutes for the owner by default: after $waitedMs ms, the decision gets $status',
    async ({ waitedMs, status, notes }) => {
      const timers = manualTimers();
      const { server, note, id, stream, actionId } = await proposeNote({ timers });

      timers.advance(waitedMs);
      const response = await decide(server, id, actionId, { approved: true });
      await stream.rest();

      expect(response.status).toBe(status);
      expect(note.notes).toEqual(notes);
    },
  );

  describe('refusals', () => {
    it('answers 400 to an invalid conversation id', async () => {
      const server = await startTestServer();
      await expectError(
        await decide(server, 'not-an-id', UNKNOWN_ID, { approved: true }),
        400,
        'invalid_request',
        'Identifiant de conversation invalide.',
      );
    });

    it('answers 400 to an invalid action id', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      await expectError(
        await decide(server, id, 'not-an-id', { approved: true }),
        400,
        'invalid_request',
        "Identifiant d'action invalide.",
      );
    });

    it.each([{}, { approved: 'true' }, { approved: null }, [true]])(
      'answers 400 to the body %j',
      async (body) => {
        const server = await startTestServer();
        const { id } = server.db.conversations.create();
        await expectError(
          await decide(server, id, UNKNOWN_ID, body),
          400,
          'invalid_request',
          INVALID_DECISION,
        );
      },
    );

    it('answers 404 to an unknown conversation, after checking the body', async () => {
      const server = await startTestServer();
      await expectError(
        await decide(server, UNKNOWN_ID, UNKNOWN_ID, { approved: true }),
        404,
        'not_found',
        'Conversation introuvable.',
      );
      await expectError(
        await decide(server, UNKNOWN_ID, UNKNOWN_ID, {}),
        400,
        'invalid_request',
        INVALID_DECISION,
      );
    });

    it('answers 401 without the access code, and decides nothing', async () => {
      const { server, note, id, stream, actionId } = await proposeNote();

      await expectError(
        await decide(server, id, actionId, { approved: true }, {}),
        401,
        'unauthorized',
        "Code d'accès incorrect.",
      );

      expect((await decide(server, id, actionId, { approved: false })).status).toBe(204);
      await stream.rest();
      expect(note.notes).toEqual([]);
    });

    it('counts in the rate limit of the other routes', async () => {
      const server = await startTestServer({ options: { rateLimitMax: 1 } });
      const { id } = server.db.conversations.create();
      expect((await decide(server, id, UNKNOWN_ID, { approved: true })).status).toBe(409);
      expect((await decide(server, id, UNKNOWN_ID, { approved: true })).status).toBe(429);
    });
  });
});
