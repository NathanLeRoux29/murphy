import {
  apiErrorSchema,
  messageListResponseSchema,
  trainingTurnConversationResponseSchema,
  type Message,
  type StreamEvent,
  type TrainingTurnRequest,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import { readSse, sseEvents, startTestServer, type TestServer } from '../../test/helpers.js';
import { gym, run } from '../../test/trainingTools.js';

/*
 * The turns the app launches (#333), from end to end with the fake model: the conversation of the
 * week created or found again, then a reply of Murphy to an instruction of the server that the
 * owner never sees. The base runs on a clock of its own, Wednesday 16 December 2026 at noon, in
 * the first week of a program started on Monday 14 December.
 */

const JSON_TYPE = 'application/json; charset=utf-8';
const REVIEW: TrainingTurnRequest = { reason: 'week-review' };

async function trainingServer(): Promise<TestServer> {
  let clock = Date.parse('2026-12-16T12:00:00.000Z');
  return startTestServer({ dbOptions: { now: () => (clock += 1_000) } });
}

/** A program of four weeks from Monday 14 December, a session in its second week. */
function seedProgram(server: TestServer) {
  const program = server.db.training.createProgram({
    title: 'Remise en forme',
    goal: 'Courir un trail de 25 km',
    startDay: '2026-12-14',
    weeks: 4,
    phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4 }],
    sessions: [gym(), run()],
  });
  const [later] = server.db.training.planSessions(program.id, 2, [gym({ day: '2026-12-23' })]);
  const [first] = server.db.training.week(program.id, 1);
  if (first === undefined || later === undefined) throw new Error('No session.');
  return { program, first, later };
}

/** The owner starts another program: the first one is archived. */
function startAnotherProgram(server: TestServer) {
  return server.db.training.createProgram({
    title: 'Trail',
    goal: 'Courir un trail de 40 km',
    startDay: '2026-12-14',
    weeks: 8,
    phases: [{ name: 'Reprise', startWeek: 1, endWeek: 8 }],
    sessions: [run()],
  });
}

function post(server: TestServer, path: string, body: unknown, signal?: AbortSignal) {
  return fetch(`${server.url}${path}`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  });
}

async function weekConversation(server: TestServer, request: TrainingTurnRequest = REVIEW) {
  const response = await post(server, '/training/conversation', request);
  expect(response.status).toBe(200);
  return trainingTurnConversationResponseSchema.parse(await response.json());
}

function launch(
  server: TestServer,
  conversationId: string,
  request: unknown = REVIEW,
  signal?: AbortSignal,
) {
  return post(server, `/conversations/${conversationId}/training-turn`, request, signal);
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

describe('the conversation of the week of the review', () => {
  it('is created once, titled « Entraînement · semaine N », then found again', async () => {
    const server = await trainingServer();
    seedProgram(server);

    const created = await weekConversation(server);
    expect(created.weekNumber).toBe(1);
    expect(server.db.conversations.get(created.conversationId)?.title).toBe(
      'Entraînement · semaine 1',
    );
    expect(await weekConversation(server)).toEqual(created);
    expect(server.db.conversations.list()).toHaveLength(1);
  });

  it('is created again when the owner deleted it', async () => {
    const server = await trainingServer();
    seedProgram(server);
    const { conversationId } = await weekConversation(server);
    server.db.conversations.remove(conversationId);

    const again = await weekConversation(server);
    expect(again.conversationId).not.toBe(conversationId);
    expect(server.db.conversations.get(again.conversationId)).toBeDefined();
  });

  it('refuses without a program, an unknown session, or a body it does not know', async () => {
    const server = await trainingServer();
    await expectError(
      await post(server, '/training/conversation', REVIEW),
      404,
      "Aucun programme d'entraînement en cours.",
    );
    seedProgram(server);
    await expectError(
      await post(server, '/training/conversation', {
        reason: 'session-done',
        sessionId: '00000000-0000-4000-8000-0000000000aa',
      }),
      404,
      'Séance introuvable.',
    );
    await expectError(
      await post(server, '/training/conversation', { reason: 'week-review', prompt: 'x' }),
      400,
      'Demande de tour invalide.',
    );
    expect(server.db.conversations.list()).toEqual([]);
  });

  it('refuses a session of a program no longer active', async () => {
    const server = await trainingServer();
    const { first } = seedProgram(server);
    startAnotherProgram(server);

    await expectError(
      await post(server, '/training/conversation', { reason: 'session-done', sessionId: first.id }),
      404,
      'Séance introuvable.',
    );
    expect(server.db.conversations.list()).toEqual([]);
  });
});

describe('the conversation of a session (#449)', () => {
  it('is created once per session, titled by its day, then found again', async () => {
    const server = await trainingServer();
    const { first, later } = seedProgram(server);
    const request = { reason: 'session-done', sessionId: first.id } as const;

    const created = await weekConversation(server, request);
    expect(created.weekNumber).toBe(1);
    expect(server.db.conversations.get(created.conversationId)?.title).toBe(
      'Séance du jeudi 17 décembre',
    );
    // The feeling saved again: the same conversation, never a second one.
    expect(await weekConversation(server, request)).toEqual(created);
    expect(server.db.conversations.list()).toHaveLength(1);

    const next = await weekConversation(server, { reason: 'session-done', sessionId: later.id });
    expect(next.weekNumber).toBe(2);
    expect(next.conversationId).not.toBe(created.conversationId);
    expect(server.db.conversations.get(next.conversationId)?.title).toBe(
      'Séance du mercredi 23 décembre',
    );
  });

  it('is not the one of the week: the review stays there', async () => {
    const server = await trainingServer();
    const { first } = seedProgram(server);

    const session = await weekConversation(server, { reason: 'session-done', sessionId: first.id });
    const week = await weekConversation(server);

    expect(week.conversationId).not.toBe(session.conversationId);
    expect(server.db.conversations.get(week.conversationId)?.title).toBe(
      'Entraînement · semaine 1',
    );
  });

  it('is created again when the owner deleted it', async () => {
    const server = await trainingServer();
    const { first } = seedProgram(server);
    const request = { reason: 'session-done', sessionId: first.id } as const;
    const { conversationId } = await weekConversation(server, request);
    server.db.conversations.remove(conversationId);

    const again = await weekConversation(server, request);
    expect(again.conversationId).not.toBe(conversationId);
    expect(server.db.conversations.get(again.conversationId)?.title).toBe(
      'Séance du jeudi 17 décembre',
    );
  });
});

describe('a turn the app launches', () => {
  it('streams the reply to an instruction of the server, never shown as a message', async () => {
    const server = await trainingServer();
    seedProgram(server);
    const { conversationId } = await weekConversation(server);
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Belle ', 'semaine !'] });

    const events = await readSse(await launch(server, conversationId));

    expectDone(events);
    const start = events[0];
    expect(start?.type).toBe('start');
    expect(start).not.toHaveProperty('userMessageId');
    // Already titled: no title is asked of the model.
    expect(events.map(({ type }) => type)).not.toContain('title');
    const shown = await messagesOf(server, conversationId);
    expect(shown.map(({ role, content }) => [role, content])).toEqual([
      ['assistant', 'Belle semaine !'],
    ]);
    // The model got the instruction as the turn it answers, a note of the server.
    const [instruction] = modelMessages(server, 0);
    expect(instruction?.role).toBe('user');
    expect(instruction?.content).toMatch(/^\[Server note/);
    expect(instruction?.content).toContain('bilan de la semaine 1');
    expect(instruction?.content).toContain('pas un message du propriétaire');
  });

  it('names the session just noted, by its day and its id, never by its title', async () => {
    const server = await trainingServer();
    const { first } = seedProgram(server);
    const request = { reason: 'session-done', sessionId: first.id } as const;
    const { conversationId } = await weekConversation(server, request);
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Bravo.'] });

    expectDone(await readSse(await launch(server, conversationId, request)));

    const [instruction] = modelMessages(server, 0);
    expect(instruction?.content).toContain(first.id);
    expect(instruction?.content).toContain(first.day);
    expect(instruction?.content).not.toContain(first.title);
  });

  it('after a session, has Murphy read what its new conversation no longer holds', async () => {
    const server = await trainingServer();
    const { first } = seedProgram(server);
    const request = { reason: 'session-done', sessionId: first.id } as const;
    const { conversationId } = await weekConversation(server, request);
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Bravo.'] });

    expectDone(await readSse(await launch(server, conversationId, request)));

    // The week (the sessions before it, their feelings) and the pains followed, by the tools.
    const text = String(modelMessages(server, 0)[0]?.content);
    expect(text).toContain('training_read (part week, semaine 1)');
    expect(text).toContain('part overview');
    expect(text).toContain('discussion est neuve, propre à cette séance');
  });

  it('keeps the instruction in the history of the next replies, ahead of its reply', async () => {
    const server = await trainingServer();
    seedProgram(server);
    const { conversationId } = await weekConversation(server);
    server.fake.enqueueStream(
      { kind: 'stream', chunks: ['Bilan.'] },
      { kind: 'stream', chunks: ['Oui.'] },
    );
    expectDone(await readSse(await launch(server, conversationId)));

    expectDone(
      await readSse(
        await post(server, `/conversations/${conversationId}/messages`, { content: 'Et après ?' }),
      ),
    );

    const history = modelMessages(server, 1);
    expect(history.map(({ role }) => role)).toEqual(['user', 'assistant', 'user']);
    expect(history[0]?.content).toContain('bilan de la semaine 1');
    expect(history[1]?.content).toBe('Bilan.');
    expect(
      (await messagesOf(server, conversationId)).map(({ role, content }) => [role, content]),
    ).toEqual([
      ['assistant', 'Bilan.'],
      ['user', 'Et après ?'],
      ['assistant', 'Oui.'],
    ]);
  });

  it('never runs twice at once, nor twice for the same instruction', async () => {
    const server = await trainingServer();
    seedProgram(server);
    const { conversationId } = await weekConversation(server);
    server.fake.enqueueStream(
      { kind: 'stall', chunks: ['Je regarde '] },
      { kind: 'stream', chunks: ['Bilan.'] },
    );
    const client = new AbortController();
    const first = await launch(server, conversationId, REVIEW, client.signal);
    await sseEvents(first).next();

    // A second press while the first turn runs.
    await expectError(await launch(server, conversationId), 409, 'Une réponse est déjà en cours.');
    // The owner stops it (#526): a client that leaves no longer would.
    expect((await post(server, `/conversations/${conversationId}/stop`, {})).status).toBe(204);
    await expect
      .poll(() => server.db.messages.list(conversationId).at(-1)?.status)
      .toBe('interrupted');

    // The same instruction again regenerates its interrupted reply: still one reply.
    expectDone(await readSse(await launch(server, conversationId)));
    expect(
      server.db.messages.list(conversationId).map(({ role, content }) => [role, content]),
    ).toEqual([['assistant', 'Bilan.']]);

    // Once answered, the same instruction is refused: the app opens the conversation as it is.
    await expectError(await launch(server, conversationId), 409, 'Murphy a déjà répondu.');
    expect(server.fake.requests.filter(({ stream }) => stream)).toHaveLength(2);
  });

  it('does not answer the same instruction twice, even after the owner wrote', async () => {
    const server = await trainingServer();
    const { first } = seedProgram(server);
    const request = { reason: 'session-done', sessionId: first.id } as const;
    const { conversationId } = await weekConversation(server, request);
    server.fake.enqueueStream(
      { kind: 'stream', chunks: ['Bravo.'] },
      { kind: 'stream', chunks: ['De rien.'] },
    );
    expectDone(await readSse(await launch(server, conversationId, request)));
    expectDone(
      await readSse(
        await post(server, `/conversations/${conversationId}/messages`, { content: 'Merci' }),
      ),
    );

    await expectError(await launch(server, conversationId, request), 409, 'Murphy a déjà répondu.');
    expect(server.db.messages.list(conversationId)).toHaveLength(3);
  });

  it('refuses a turn in the conversation of a program no longer active', async () => {
    const server = await trainingServer();
    seedProgram(server);
    const { conversationId } = await weekConversation(server);
    startAnotherProgram(server);

    await expectError(
      await launch(server, conversationId),
      409,
      "Cette discussion est celle d'un programme qui n'est plus en cours.",
    );
    expect(server.fake.requests).toEqual([]);
    expect(server.db.messages.list(conversationId)).toEqual([]);
  });

  it('retries a failed turn with its instruction', async () => {
    const server = await trainingServer();
    seedProgram(server);
    const { conversationId } = await weekConversation(server);
    server.fake.enqueueStream(
      { kind: 'error', status: 500 },
      { kind: 'stream', chunks: ['Bilan.'] },
    );
    const failed = await readSse(await launch(server, conversationId));
    expect(failed.map(({ type }) => type)).toContain('error');

    const events = await readSse(
      await post(server, `/conversations/${conversationId}/messages/retry`, {}),
    );

    expectDone(events);
    expect(events[0]).not.toHaveProperty('userMessageId');
    expect(modelMessages(server, 1)[0]?.content).toContain('bilan de la semaine 1');
    expect(
      (await messagesOf(server, conversationId)).map(({ role, content }) => [role, content]),
    ).toEqual([['assistant', 'Bilan.']]);
  });

  it('refuses the review outside the conversation of a week, or an unknown body', async () => {
    const server = await trainingServer();
    const { first } = seedProgram(server);
    const other = server.db.conversations.create();
    const { conversationId } = await weekConversation(server);
    const session = await weekConversation(server, { reason: 'session-done', sessionId: first.id });

    await expectError(
      await launch(server, other.id),
      409,
      "Cette discussion n'est pas celle d'une semaine d'entraînement.",
    );
    // The review of the week never runs in the conversation of a session.
    await expectError(
      await launch(server, session.conversationId),
      409,
      "Cette discussion n'est pas celle d'une semaine d'entraînement.",
    );
    await expectError(
      await launch(server, conversationId, { reason: 'week-review', prompt: 'x' }),
      400,
      'Demande de tour invalide.',
    );
    expect(server.fake.requests).toEqual([]);
    expect(server.db.messages.list(conversationId)).toEqual([]);
  });

  it('refuses the turn after a session outside the conversation of that session (#449)', async () => {
    const server = await trainingServer();
    const { first, later } = seedProgram(server);
    const done = { reason: 'session-done', sessionId: first.id } as const;
    const week = await weekConversation(server);
    const own = await weekConversation(server, done);
    const another = await weekConversation(server, { reason: 'session-done', sessionId: later.id });
    const refusal = "Cette discussion n'est pas celle de cette séance.";

    for (const conversationId of [
      week.conversationId,
      another.conversationId,
      server.db.conversations.create().id,
    ]) {
      await expectError(await launch(server, conversationId, done), 409, refusal);
    }
    startAnotherProgram(server);
    await expectError(
      await launch(server, own.conversationId, done),
      409,
      "Cette discussion est celle d'un programme qui n'est plus en cours.",
    );
    expect(server.fake.requests).toEqual([]);
  });
});

describe('the turn after a week validated (#337)', () => {
  /** A card « Semaine 2 » of a conversation, carried out or not. */
  function weekCard(
    server: TestServer,
    programId: string,
    { done = true, tool = 'training_week_propose' } = {},
  ) {
    const conversationId = server.db.conversations.create().id;
    const messageId = server.db.messages.append({
      conversationId,
      role: 'assistant',
      content: 'Voici la semaine 2.',
      status: 'complete',
    }).id;
    const action = server.db.actions.propose({
      messageId,
      tool,
      args: { weekNumber: 2, sessions: [], target: { programId, from: '2026-12-21', week: [] } },
      proposal: { title: 'Semaine 2', detail: 'Du lun. 21 déc. au dim. 27 déc.' },
    });
    if (done) {
      server.db.actions.start(action.id);
      server.db.actions.finish(action.id, { state: 'done' });
    }
    return { conversationId, actionId: action.id };
  }

  it('asks Murphy to propose the sessions of the week in the agenda, once', async () => {
    const server = await trainingServer();
    const { program } = seedProgram(server);
    const { conversationId, actionId } = weekCard(server, program.id);
    const request = { reason: 'week-validated', actionId } as const;
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Je les mets dans ton agenda.'] });

    expectDone(await readSse(await launch(server, conversationId, request)));

    const [instruction] = modelMessages(server, 0);
    const text = String(instruction?.content);
    expect(text).toContain('valider la semaine 2');
    expect(text).toContain(actionId);
    expect(text).toContain('calendar_create_event');
    expect(text).toContain('trainingSessionId');
    expect(text).toContain('Au plus 5 cartes');
    await expectError(await launch(server, conversationId, request), 409, 'Murphy a déjà répondu.');
  });

  it('refuses a card of another conversation, not carried out, or no week', async () => {
    const server = await trainingServer();
    const { program } = seedProgram(server);
    const done = weekCard(server, program.id);
    const pending = weekCard(server, program.id, { done: false });
    const other = weekCard(server, program.id, { tool: 'training_log' });
    const refusal = "Cette carte n'est pas une semaine validée de cette discussion.";

    for (const [conversationId, actionId] of [
      [pending.conversationId, done.actionId],
      [pending.conversationId, pending.actionId],
      [other.conversationId, other.actionId],
      [done.conversationId, '00000000-0000-4000-8000-0000000000aa'],
    ] as const) {
      await expectError(
        await launch(server, conversationId, { reason: 'week-validated', actionId }),
        409,
        refusal,
      );
    }
    startAnotherProgram(server);
    await expectError(
      await launch(server, done.conversationId, {
        reason: 'week-validated',
        actionId: done.actionId,
      }),
      409,
      "Cette discussion est celle d'un programme qui n'est plus en cours.",
    );
    // The conversation of a week is the card's own: none is created for it.
    await expectError(
      await post(server, '/training/conversation', {
        reason: 'week-validated',
        actionId: done.actionId,
      }),
      400,
      'Demande de tour invalide.',
    );
    expect(server.fake.requests).toEqual([]);
  });
});

describe('the pains of the morning after a session (#528)', () => {
  /** The first session done, the knee and the back noted during it; the ankle not. */
  function seedPains(server: TestServer) {
    const seeded = seedProgram(server);
    const knee = server.db.training.createPain({ zone: 'Genou droit' });
    const back = server.db.training.createPain({ zone: 'Bas du dos' });
    const ankle = server.db.training.createPain({ zone: 'Cheville' });
    server.db.training.giveFeedback(seeded.first.id, {
      difficulty: 6,
      form: 'normal',
      note: null,
      pains: [
        { painId: knee.id, value: 3 },
        { painId: back.id, value: 2 },
      ],
    });
    return { ...seeded, knee, back, ankle };
  }

  it('runs in the conversation of the session, the one of the turn after it', async () => {
    const server = await trainingServer();
    const { first, knee } = seedPains(server);

    const morning = await weekConversation(server, {
      reason: 'pains-morning',
      sessionId: first.id,
      painIds: [knee.id],
    });

    expect(morning).toEqual(
      await weekConversation(server, { reason: 'session-done', sessionId: first.id }),
    );
    expect(server.db.conversations.get(morning.conversationId)?.title).toBe(
      'Séance du jeudi 17 décembre',
    );
  });

  it('has Murphy ask how the pains are, after which session, read by the tools', async () => {
    const server = await trainingServer();
    const { first, knee, back } = seedPains(server);
    const request: TrainingTurnRequest = {
      reason: 'pains-morning',
      sessionId: first.id,
      painIds: [knee.id, back.id],
    };
    const { conversationId } = await weekConversation(server, request);
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Et ce genou, ce matin ?'] });

    expectDone(await readSse(await launch(server, conversationId, request)));

    const text = String(modelMessages(server, 0)[0]?.content);
    expect(text).toContain(first.id);
    expect(text).toContain('jeudi 17 décembre');
    expect(text).toContain(knee.id);
    expect(text).toContain(back.id);
    expect(text).toContain('part overview');
    expect(text).toContain('demande-lui comment vont ces douleurs ce matin');
    // Never the text the owner wrote: the zones are read by the tools.
    expect(text).not.toContain('Genou droit');
    expect(text).not.toContain(first.title);
    const [reply] = await messagesOf(server, conversationId);
    expect(reply).toMatchObject({ role: 'assistant', content: 'Et ce genou, ce matin ?' });
  });

  it('answered « Moins bien », has Murphy know it, and ask what is going on', async () => {
    const server = await trainingServer();
    const { first, knee } = seedPains(server);
    const request: TrainingTurnRequest = {
      reason: 'pains-morning',
      sessionId: first.id,
      painIds: [knee.id],
      answer: 'worse',
    };
    const { conversationId } = await weekConversation(server, request);
    server.fake.enqueueStream({ kind: 'stream', chunks: ['Que se passe-t-il ?'] });

    expectDone(await readSse(await launch(server, conversationId, request)));

    const text = String(modelMessages(server, 0)[0]?.content);
    expect(text).toContain('cette douleur va moins bien');
    // La réponse peut attendre dans la file du téléphone : rien n'affirme qu'elle est notée.
    expect(text).not.toContain('déjà notée');
    expect(text).toContain('arrive avec la prochaine synchronisation');
    expect(text).toContain('ne la contredis pas');
    expect(text).toContain('demande-lui ce qui se passe');
    expect(text).not.toContain('demande-lui comment va');
  });

  it('refuses a pain not noted during the session, or another conversation', async () => {
    const server = await trainingServer();
    const { first, later, knee, ankle } = seedPains(server);
    const own = await weekConversation(server, { reason: 'session-done', sessionId: first.id });
    const another = await weekConversation(server, {
      reason: 'session-done',
      sessionId: later.id,
    });

    await expectError(
      await launch(server, own.conversationId, {
        reason: 'pains-morning',
        sessionId: first.id,
        painIds: [knee.id, ankle.id],
      }),
      409,
      "Ces douleurs n'ont pas été notées pendant cette séance.",
    );
    await expectError(
      await launch(server, another.conversationId, {
        reason: 'pains-morning',
        sessionId: first.id,
        painIds: [knee.id],
      }),
      409,
      "Cette discussion n'est pas celle de cette séance.",
    );
    expect(server.fake.requests).toEqual([]);
  });
});
