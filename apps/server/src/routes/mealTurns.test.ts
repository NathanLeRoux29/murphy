import {
  actionSchema,
  addDays,
  messageSchema,
  weekStart,
  type RecipeContent,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import { fakeRecipeReader } from '../../test/fakeRecipeReader.js';
import { readSse, startTestServer, type TestServer } from '../../test/helpers.js';
import { localDateTime, serverTimeZone } from '../tools/date.js';

/** Wednesday 30 December 2026 at noon UTC: the same day in any time zone of a few hours. */
const NOW = Date.UTC(2026, 11, 30, 12);
const TODAY = localDateTime(new Date(NOW), serverTimeZone()).day;
const TOMORROW = addDays(TODAY, 1);
const NEXT = addDays(weekStart(TODAY), 7);

const CURRY: RecipeContent = {
  title: 'Curry de poulet',
  servings: 2,
  prepMinutes: 15,
  cookMinutes: 20,
  category: 'main',
  ingredients: [
    { quantity: 300, unit: 'g', name: 'blancs de poulet', detail: null },
    { quantity: 20, unit: 'cl', name: 'lait de coco', detail: null },
  ],
  steps: [{ text: 'Cuire 20 min.', durationSeconds: 1200 }],
};

/** The app on the fake model, the notebook and the week offered, its clock on that Wednesday. */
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

describe('Murphy and the week of meals', () => {
  it('changes one slot directly, its card showing before and after, kept with the reply', async () => {
    const server = await start();
    const curry = server.db.recipes.create(CURRY, { kind: 'manual' });
    server.db.meals.put(TOMORROW, 'dinner', { text: 'Pizza' });
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [
          {
            name: 'meals',
            arguments: JSON.stringify({
              action: 'set',
              date: TOMORROW,
              meal: 'dinner',
              recipeId: curry.id,
            }),
          },
        ],
      },
      { kind: 'stream', chunks: ['C’est fait.'] },
    );
    const { conversationId, events } = await send(server, 'mets plutôt le curry demain soir');
    const [result] = ofType(events, 'tool-result');
    expect(result).toMatchObject({
      tool: 'meals',
      label: 'a mis « Curry de poulet » jeudi soir',
      state: 'done',
      meal: {
        action: 'changed',
        date: TOMORROW,
        meal: 'dinner',
        before: { kind: 'text', title: 'Pizza' },
        after: { kind: 'recipe', title: 'Curry de poulet' },
      },
    });
    expect(server.db.meals.slot(TOMORROW, 'dinner')?.recipe?.id).toBe(curry.id);
    const messages = (
      await server.app.inject({
        method: 'GET',
        url: `/conversations/${conversationId}/messages`,
        headers: server.authHeaders,
      })
    ).json<{ messages: unknown[] }>();
    const reply = messageSchema.parse(messages.messages.at(-1));
    expect(reply.activity?.[0]?.meal).toMatchObject({ action: 'changed' });
  });

  it('marks « Faire les courses » under the reply that adds up the shopping', async () => {
    const server = await start();
    const curry = server.db.recipes.create(CURRY, { kind: 'manual' });
    server.db.meals.put(TODAY, 'dinner', { recipeId: curry.id });
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ name: 'meals', arguments: JSON.stringify({ action: 'shopping' }) }],
      },
      { kind: 'stream', chunks: ['Il te faut 2 ingrédients.'] },
    );
    const { events } = await send(server, 'fais les courses de la semaine');
    const [result] = ofType(events, 'tool-result');
    expect(result?.meal).toEqual({
      action: 'shopping',
      start: weekStart(TODAY),
      from: TODAY,
      meals: 1,
      needs: 2,
    });
    // The shopping goes nowhere until the owner sends it from the screen.
    expect(server.db.lists.list().filter((list) => !list.fixed)).toEqual([]);
  });

  it('proposes a week on a card, the owner unchecks a line, then confirms the rest', async () => {
    const server = await start();
    const curry = server.db.recipes.create(CURRY, { kind: 'manual' });
    const args = {
      start: NEXT,
      slots: [
        { date: NEXT, meal: 'dinner', recipeId: curry.id },
        { date: addDays(NEXT, 1), meal: 'lunch', leftoversOf: { date: NEXT, meal: 'dinner' } },
        { date: addDays(NEXT, 1), meal: 'dinner', text: 'Resto' },
      ],
    };
    server.fake.enqueueStream(
      { kind: 'toolCalls', calls: [{ name: 'meals_plan', arguments: JSON.stringify(args) }] },
      { kind: 'stream', chunks: ['Voici la semaine.'] },
    );
    const { events } = await send(server, 'prépare-moi la semaine prochaine');
    const [proposed] = ofType(events, 'action-proposed');
    expect(proposed?.action.proposal).toMatchObject({
      title: 'Remplir la semaine du 4 janv. ?',
      meal: { kind: 'plan', start: NEXT },
    });
    expect(proposed?.action.proposal.meal?.lines.map((line) => line.checked)).toEqual([
      true,
      true,
      true,
    ]);
    // The app never reads what the server froze.
    expect(proposed?.action.args).toEqual(args);
    const id = proposed?.action.id ?? '';

    // The app only unchecks: other slots are refused, the card left as it was.
    const otherSlots = await server.app.inject({
      method: 'PATCH',
      url: `/actions/${id}`,
      headers: server.authHeaders,
      payload: { args: { ...args, slots: args.slots.slice(0, 1) } },
    });
    expect(otherSlots.statusCode).toBe(400);

    const edited = await server.app.inject({
      method: 'PATCH',
      url: `/actions/${id}`,
      headers: server.authHeaders,
      payload: { args: { ...args, unchecked: [{ date: addDays(NEXT, 1), meal: 'dinner' }] } },
    });
    expect(edited.statusCode).toBe(200);
    expect(
      actionSchema.parse(edited.json()).proposal.meal?.lines.map((line) => line.checked),
    ).toEqual([true, true, false]);

    const decided = await server.app.inject({
      method: 'POST',
      url: `/actions/${id}/decision`,
      headers: server.authHeaders,
      payload: { decision: 'confirm' },
    });
    expect(actionSchema.parse(decided.json())).toMatchObject({
      state: 'done',
      result: { label: '2 cases remplies' },
    });
    expect(server.db.meals.week(NEXT).slots.map(({ date, meal }) => `${date} ${meal}`)).toEqual([
      `${NEXT} dinner`,
      `${addDays(NEXT, 1)} lunch`,
    ]);
  });

  it('gives the model the rules of the week with its tools', async () => {
    const server = await start();
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Bonjour.'] });
    await send(server, 'Bonjour');
    const body = server.fake.requests.find((request) => request.stream)?.body as {
      messages: { role: string; content: string }[];
      tools: { function: { name: string } }[];
    };
    expect(body.messages[0]?.content).toContain('Consignes pour les repas de la semaine :');
    expect(body.tools.map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining(['meals', 'meals_plan']),
    );
  });
});
