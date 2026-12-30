import { actionSchema, messageSchema, type StreamEvent } from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import { fakeRecipeReader } from '../../test/fakeRecipeReader.js';
import { readSse, startTestServer, type TestServer } from '../../test/helpers.js';

/** Wednesday 30 December 2026 at noon UTC. */
const NOW = Date.UTC(2026, 11, 30, 12);

/** The app on the fake model, the kitchen offered, its clock on that Wednesday. */
async function start(): Promise<TestServer> {
  let clock = NOW;
  return startTestServer({
    recipeReader: fakeRecipeReader().reader,
    dbOptions: { now: () => (clock += 1_000) },
  });
}

/** Sends `content` in a new conversation, and reads the reply to its end. */
async function send(server: TestServer, content: string) {
  const conversation = (
    await server.app.inject({
      method: 'POST',
      url: '/conversations',
      headers: server.authHeaders,
    })
  ).json<{ id: string }>();
  const response = await fetch(`${server.url}/conversations/${conversation.id}/messages`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  return { conversationId: conversation.id, events: await readSse(response) };
}

function ofType<T extends StreamEvent['type']>(events: StreamEvent[], type: T) {
  return events.filter((event): event is Extract<StreamEvent, { type: T }> => event.type === type);
}

describe('Murphy and the stock', () => {
  it('changes the stock directly, its card showing before and after, kept with the reply', async () => {
    const server = await start();
    const milk = server.db.pantry.add({
      name: 'Lait',
      quantity: 1,
      unit: 'l',
      place: 'fridge',
      expiresOn: null,
    }).item;
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ name: 'pantry', arguments: JSON.stringify({ action: 'remove', name: 'lait' }) }],
      },
      { kind: 'stream', chunks: ['C’est noté.'] },
    );
    const { conversationId, events } = await send(server, 'j’ai fini le lait');
    const [result] = ofType(events, 'tool-result');
    expect(result).toMatchObject({
      tool: 'pantry',
      label: 'a retiré « lait » du placard',
      state: 'done',
      pantry: {
        action: 'changed',
        items: [
          {
            id: milk.id,
            before: { name: 'Lait', quantity: 1, unit: 'l', place: 'fridge', expiresOn: null },
            after: null,
          },
        ],
      },
    });
    expect(server.db.pantry.count()).toBe(0);
    const messages = (
      await server.app.inject({
        method: 'GET',
        url: `/conversations/${conversationId}/messages`,
        headers: server.authHeaders,
      })
    ).json<{ messages: unknown[] }>();
    const reply = messageSchema.parse(messages.messages.at(-1));
    expect(reply.activity?.[0]?.pantry).toMatchObject({ action: 'changed' });
  });

  it('proposes many products on a card, the owner checks a line not food, then confirms', async () => {
    const server = await start();
    const args = {
      items: [
        { name: 'Lait demi-écrémé', quantity: 2, unit: 'l', place: 'fridge' },
        { name: 'Jambon', quantity: 4, unit: 'tranches' },
        { name: 'Sac cabas', food: false },
      ],
    };
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'pantry_add', arguments: JSON.stringify(args) }] },
      { kind: 'stream', chunks: ['Voici ce que je lis.'] },
    );
    const { events } = await send(server, 'mets ça dans le placard');
    const [proposed] = ofType(events, 'action-proposed');
    expect(proposed?.action.proposal).toMatchObject({
      title: 'Ajouter 3 produits au placard ?',
      pantry: { kind: 'add' },
    });
    expect(proposed?.action.proposal.pantry?.lines.map((line) => line.checked)).toEqual([
      true,
      true,
      false,
    ]);
    // The app never reads what the server froze.
    expect(proposed?.action.args).toEqual(args);
    const id = proposed?.action.id ?? '';

    // The app only checks or unchecks: other products are refused, the card left as it was.
    const otherItems = await server.app.inject({
      method: 'PATCH',
      url: `/actions/${id}`,
      headers: server.authHeaders,
      payload: { args: { items: args.items.slice(0, 1) } },
    });
    expect(otherItems.statusCode).toBe(400);

    const edited = await server.app.inject({
      method: 'PATCH',
      url: `/actions/${id}`,
      headers: server.authHeaders,
      payload: { args: { ...args, unchecked: [1] } },
    });
    expect(edited.statusCode).toBe(200);
    expect(
      actionSchema.parse(edited.json()).proposal.pantry?.lines.map((line) => line.checked),
    ).toEqual([true, false, true]);

    const decided = await server.app.inject({
      method: 'POST',
      url: `/actions/${id}/decision`,
      headers: server.authHeaders,
      payload: { decision: 'confirm' },
    });
    expect(actionSchema.parse(decided.json())).toMatchObject({
      state: 'done',
      result: { label: '2 produits ajoutés au placard' },
    });
    expect(server.db.pantry.list().map((item) => item.name)).toEqual([
      'Lait demi-écrémé',
      'Sac cabas',
    ]);
  });

  it('gives the model the rules of the stock with its tools', async () => {
    const server = await start();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Bonjour.'] });
    await send(server, 'Bonjour');
    const body = server.fake.requests.find((request) => request.stream)?.body as {
      messages: { role: string; content: string }[];
      tools: { function: { name: string } }[];
    };
    expect(body.messages[0]?.content).toContain('Consignes pour le placard :');
    expect(body.tools.map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining(['pantry', 'pantry_add']),
    );
  });
});
