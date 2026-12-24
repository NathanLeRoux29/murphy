import { apiErrorSchema } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { readSse, startTestServer, type TestServer } from '../../test/helpers.js';
import { SPOKEN_INSTRUCTIONS } from '../llm/chatInstructions.js';

function post(server: TestServer, conversationId: string, body: unknown): Promise<Response> {
  return fetch(`${server.url}/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** The system instructions of each reply request, in order. */
function systemTexts(server: TestServer): (string | undefined)[] {
  return server.fake.requests
    .filter((request) => request.stream)
    .map(
      (request) =>
        (request.body as { messages: { role: string; content: string }[] }).messages.find(
          ({ role }) => role === 'system',
        )?.content,
    );
}

describe('a message said aloud (`spoken`)', () => {
  it('gives its turn the rules of a reply to be heard, and the next written message none', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();

    await readSse(await post(server, id, { content: 'Quelle heure est-il ?', spoken: true }));
    await readSse(await post(server, id, { content: 'Et demain ?' }));
    await readSse(await post(server, id, { content: 'Merci', spoken: false }));

    const [spoken, written, notSpoken] = systemTexts(server);
    expect(spoken).toContain(SPOKEN_INSTRUCTIONS);
    expect(written).not.toContain(SPOKEN_INSTRUCTIONS);
    expect(notSpoken).not.toContain(SPOKEN_INSTRUCTIONS);
  });

  it('turns the reasoning off for its turn, and for it alone (#523)', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();

    await readSse(await post(server, id, { content: 'Ajoute du lait.', spoken: true }));
    await readSse(await post(server, id, { content: 'Et demain ?' }));

    const [spoken, written] = server.fake.requests
      .filter((request) => request.stream)
      .map((request) => request.body as Record<string, unknown>);
    expect(spoken?.['chat_template_kwargs']).toEqual({ enable_thinking: false });
    expect(written).not.toHaveProperty('chat_template_kwargs');
  });

  it('stores the message as any other: what was said, nothing more', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();

    await readSse(await post(server, id, { content: 'Quelle heure est-il ?', spoken: true }));

    const [message] = server.db.messages.list(id);
    expect(message).toMatchObject({ role: 'user', content: 'Quelle heure est-il ?' });
    expect(message).not.toHaveProperty('spoken');
  });

  it('refuses a `spoken` that is not true or false', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();

    const response = await post(server, id, { content: 'Salut', spoken: 'oui' });

    expect(response.status).toBe(400);
    expect(apiErrorSchema.parse(await response.json()).error.code).toBe('invalid_request');
    expect(systemTexts(server)).toEqual([]);
  });
});
