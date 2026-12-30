import {
  actionSchema,
  messageSchema,
  recipeSchema,
  type RecipeContent,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import { fakeRecipeReader } from '../../test/fakeRecipeReader.js';
import { readSse, startTestServer, type TestServer } from '../../test/helpers.js';

const PAGE = 'https://exemple-recettes.fr/gratin';
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('reste'),
]);

const GRATIN: RecipeContent = {
  title: 'Gratin dauphinois',
  servings: 6,
  prepMinutes: 20,
  cookMinutes: 60,
  category: 'main',
  ingredients: [{ quantity: 1.2, unit: 'kg', name: 'pommes de terre', detail: null }],
  steps: [{ text: 'Cuire 1 h.', durationSeconds: 3600 }],
};

/** The app on the fake model, the notebook offered on a fake reader whose page holds the gratin. */
async function start(): Promise<TestServer & { photoUrls: string[] }> {
  const recipes = fakeRecipeReader({
    recipe: (url) => ({
      ok: true,
      page: {
        url,
        site: new URL(url).hostname,
        recipe: { content: GRATIN, imageUrl: 'https://cdn.exemple-recettes.fr/gratin.png' },
      },
    }),
    photo: () => ({ ok: true, data: PNG }),
  });
  const server = await startTestServer({ recipeReader: recipes.reader });
  return { ...server, photoUrls: recipes.photoUrls };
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

describe('Murphy and the notebook of recipes', () => {
  it('proposes the recipe of a link on a card, then keeps it with the photo of the site', async () => {
    const server = await start();
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ name: 'recipes_save', arguments: JSON.stringify({ url: PAGE }) }],
      },
      { kind: 'stream', chunks: ['Voici la carte.'] },
    );
    const { events } = await send(server, `garde cette recette ${PAGE}`);
    const [proposed] = ofType(events, 'action-proposed');
    expect(proposed?.action.proposal).toMatchObject({
      title: 'Garder dans le carnet ?',
      recipe: {
        kind: 'save',
        recipe: { title: 'Gratin dauphinois', source: { kind: 'link', url: PAGE } },
        sitePhoto: true,
        warning: null,
        duplicate: null,
      },
    });
    // The app never reads what the server froze: the address of the photo stays on the server.
    expect(proposed?.action.args).toEqual({ url: PAGE });
    expect(server.photoUrls).toEqual([]);

    const decided = await server.app.inject({
      method: 'POST',
      url: `/actions/${proposed?.action.id ?? ''}/decision`,
      headers: server.authHeaders,
      payload: { decision: 'confirm' },
    });
    const done = actionSchema.parse(decided.json());
    expect(done).toMatchObject({ state: 'done', result: { label: 'Gardée dans le carnet' } });
    const recipeId = done.result?.recipeId ?? '';
    const recipe = recipeSchema.parse(
      (
        await server.app.inject({
          method: 'GET',
          url: `/recipes/${recipeId}`,
          headers: server.authHeaders,
        })
      ).json(),
    );
    expect(recipe).toMatchObject({ title: 'Gratin dauphinois', hasPhoto: true });
    expect(server.photoUrls).toEqual(['https://cdn.exemple-recettes.fr/gratin.png']);
  });

  it('words the bubble of a change from its arguments, the card saying before and after', async () => {
    const server = await start();
    const kept = server.db.recipes.create(GRATIN, { kind: 'manual' });
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [
          {
            name: 'recipes',
            arguments: JSON.stringify({
              action: 'update',
              id: kept.id,
              position: 1,
              ingredient: '1,5 kg de pommes de terre',
            }),
          },
        ],
      },
      { kind: 'stream', chunks: ['C’est corrigé.'] },
    );
    const { events } = await send(server, 'corrige le gratin');
    const [result] = ofType(events, 'tool-result');
    expect(result).toMatchObject({
      label: 'a corrigé pommes de terre : 1,5 kg',
      recipe: { change: { field: 'ingredient', before: '1,2 kg pommes de terre' } },
    });
  });

  it('shows the recipes a search found as small cards under the bubble, kept with the reply', async () => {
    const server = await start();
    const kept = server.db.recipes.create(GRATIN, { kind: 'manual' });
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [
          { name: 'recipes', arguments: JSON.stringify({ action: 'search', query: 'gratin' }) },
        ],
      },
      { kind: 'stream', chunks: ['Ton carnet a le gratin.'] },
    );
    const { conversationId, events } = await send(server, 'une idée avec des pommes de terre ?');
    const [result] = ofType(events, 'tool-result');
    expect(result).toMatchObject({
      tool: 'recipes',
      label: 'a cherché « gratin » dans ton carnet',
      state: 'done',
      recipe: { action: 'found', recipes: [{ id: kept.id, title: 'Gratin dauphinois' }] },
    });
    const messages = (
      await server.app.inject({
        method: 'GET',
        url: `/conversations/${conversationId}/messages`,
        headers: server.authHeaders,
      })
    ).json<{ messages: unknown[] }>();
    const reply = messageSchema.parse(messages.messages.at(-1));
    expect(reply.activity?.[0]?.recipe).toMatchObject({ action: 'found' });
  });

  it('gives the model the rules of the notebook with its tools', async () => {
    const server = await start();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Bonjour.'] });
    await send(server, 'Bonjour');
    const body = server.fake.requests.find((request) => request.stream)?.body as {
      messages: { role: string; content: string }[];
      tools: { function: { name: string } }[];
    };
    expect(body.messages[0]?.content).toContain('Consignes pour le carnet de recettes :');
    expect(body.tools.map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining(['recipes', 'recipes_save', 'recipes_delete']),
    );
  });
});
