import { describe, expect, it } from 'vitest';
import { readSse, startTestServer, type TestServer } from '../../test/helpers.js';
import { fakePageReader } from '../../test/fakePageReader.js';
import { fakeSearxng } from '../../test/fakeSearxng.js';
import { TRAINING_READ_INSTRUCTIONS, trainingInstructions } from '../llm/chatInstructions.js';
import { TRAINING_HELD_TOOL_NAMES } from '../tools/trainingOffer.js';
import { TRAINING_READ_TOOL_NAME } from '../tools/trainingRead.js';

/*
 * What a turn weighs, sent to the model (#524): the tools that write the training and their rules
 * go only where they serve. Measured on the server of the tests, with web search: neither the
 * agenda nor Gmail.
 */

/**
 * The system message, the names of the tools and the size of a streamed request of the fake model
 * (a reply's, not a title's).
 */
function requestOf(server: TestServer, index: number) {
  const streamed = server.fake.requests.filter(({ stream }) => stream);
  const body = streamed[index]?.body as {
    messages: { role: string; content: unknown }[];
    tools?: { function: { name: string } }[];
  };
  return {
    system: String(body.messages.find(({ role }) => role === 'system')?.content),
    names: (body.tools ?? []).map(({ function: { name } }) => name),
    chars: JSON.stringify(body).length,
  };
}

function ask(server: TestServer, conversationId: string, content: string) {
  return fetch(`${server.url}/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ content }),
  }).then(readSse);
}

async function startServer(): Promise<TestServer> {
  return startTestServer({
    web: { search: fakeSearxng().service, reader: fakePageReader().reader },
  });
}

/** A conversation where an earlier reply of Murphy read the training. */
function trainingConversation(server: TestServer): string {
  const { id } = server.db.conversations.create();
  server.db.messages.append({
    conversationId: id,
    role: 'user',
    content: 'Où en est mon programme ?',
    status: 'complete',
  });
  const reply = server.db.messages.append({
    conversationId: id,
    role: 'assistant',
    content: '',
    status: 'complete',
  });
  server.db.messages.update(reply.id, {
    content: 'Tu en es à la semaine 2.',
    status: 'complete',
    activity: [{ label: 'a lu', state: 'done', tool: TRAINING_READ_TOOL_NAME }],
  });
  return id;
}

describe('the weight of a turn sent to the model (#524)', () => {
  it('leaves the writes of the training and their rules out of « Ajoute du lait »', async () => {
    const server = await startServer();
    server.fake.enqueueStream(
      { kind: 'stream', chunks: ['Ajouté.'] },
      { kind: 'stream', chunks: ['Ajouté.'] },
    );
    const plain = server.db.conversations.create().id;
    await ask(server, plain, 'Ajoute du lait');
    const training = trainingConversation(server);
    await ask(server, training, 'Ajoute du lait');

    const light = requestOf(server, 0);
    const whole = requestOf(server, 1);
    expect(light.names).toContain(TRAINING_READ_TOOL_NAME);
    for (const name of TRAINING_HELD_TOOL_NAMES) {
      expect(light.names).not.toContain(name);
      expect(whole.names).toContain(name);
    }
    expect(light.system).toContain(TRAINING_READ_INSTRUCTIONS);
    expect(light.system).not.toContain(trainingInstructions(true));
    expect(whole.system).toContain(trainingInstructions(true));
    // Measured on 2026-12-24: 59 048 characters before (#524), 29 886 after; 59 160 in the
    // conversation of the training, its history included.
    // Room is left for the rules and the tools to change: the light request stays well below.
    expect(whole.chars).toBeGreaterThan(45_000);
    expect(light.chars).toBeLessThan(40_000);
    expect(light.chars).toBeLessThan(whole.chars * 0.7);
  });

  it('offers them, with their rules, in the reply once it has read the training', async () => {
    const server = await startServer();
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ name: TRAINING_READ_TOOL_NAME, arguments: '{"part":"overview"}' }],
      },
      { kind: 'stream', chunks: ['Je peux la décaler.'] },
    );
    const { id } = server.db.conversations.create();
    await ask(server, id, 'Décale ma séance de demain');

    expect(server.fake.requests.filter(({ stream }) => stream)).toHaveLength(2);
    const before = requestOf(server, 0);
    const after = requestOf(server, 1);
    expect(before.names).not.toContain(TRAINING_HELD_TOOL_NAMES[1]);
    for (const name of TRAINING_HELD_TOOL_NAMES) expect(after.names).toContain(name);
    expect(after.system).toContain(trainingInstructions(true));
    expect(after.system).not.toContain(TRAINING_READ_INSTRUCTIONS);
  });
});
