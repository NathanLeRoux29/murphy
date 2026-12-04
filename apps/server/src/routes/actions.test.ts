import {
  actionSchema,
  apiErrorSchema,
  messageListResponseSchema,
  type Action,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it, vi } from 'vitest';
import { buildTestApp, sseEvents, startTestServer } from '../../test/helpers.js';
import { manualTimers } from '../../test/timers.js';
import {
  createTestWriteTool,
  TEST_OUTAGE_WORD,
  TEST_WRITE_TOOL_NAME,
  type TestNote,
} from '../../test/testWriteTool.js';
import { shownAction } from '../db/actions.js';
import type { Db } from '../db/client.js';
import type { ToolContext, ToolResult } from '../tools/registry.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const NOTE: TestNote = { title: 'Courses', body: 'Lait, beurre.' };
const PROPOSAL = { title: 'Note : Courses', detail: 'Lait, beurre.' };

const CONFLICTS = {
  running: 'Cette action est déjà en cours.',
  done: 'Cette action est déjà faite.',
  cancelled: 'Cette action est annulée.',
} as const;

function expectError(
  response: { statusCode: number; json(): unknown },
  status: number,
  code: string,
  message: string,
): void {
  expect(response.statusCode).toBe(status);
  expect(apiErrorSchema.parse(response.json()).error).toEqual({ code, message });
}

/** A reply of Murphy that proposed a note: its action, waiting for the owner. */
function seedAction(db: Db, note: TestNote = NOTE) {
  const { id: conversationId } = db.conversations.create();
  db.messages.append({ conversationId, role: 'user', content: 'Note ça.', status: 'complete' });
  const reply = db.messages.append({
    conversationId,
    role: 'assistant',
    content: 'Je te propose une note.',
    status: 'complete',
  });
  const stored = db.actions.propose({
    messageId: reply.id,
    tool: TEST_WRITE_TOOL_NAME,
    args: note,
    proposal: { title: `Note : ${note.title}`, detail: note.body },
  });
  return { conversationId, messageId: reply.id, action: shownAction(stored) };
}

/** The app with the test write tool, its run replaced when given. */
async function setup(run?: (note: TestNote, context: ToolContext) => Promise<ToolResult>) {
  const test = await buildTestApp({
    extraTools: [createTestWriteTool(run === undefined ? {} : { run })],
  });
  const { app, authHeaders } = test;
  /** A request with a JSON body, or none. */
  const send = (method: 'PATCH' | 'POST', url: string, payload: object | undefined) =>
    app.inject({
      method,
      url,
      headers: authHeaders,
      ...(payload === undefined ? {} : { payload }),
    });
  const decide = (id: string, payload: object | undefined) =>
    send('POST', `/actions/${id}/decision`, payload);
  return {
    ...test,
    edit: (id: string, payload: object | undefined) => send('PATCH', `/actions/${id}`, payload),
    decide,
    confirm: (id: string) => decide(id, { decision: 'confirm' }),
    cancel: (id: string) => decide(id, { decision: 'cancel' }),
    actionsOf: async (conversationId: string) => {
      const response = await app.inject({
        method: 'GET',
        url: `/conversations/${conversationId}/messages`,
        headers: authHeaders,
      });
      return messageListResponseSchema.parse(response.json()).messages.map((m) => m.actions);
    },
  };
}

describe('action routes', () => {
  it('rejects every route without the access code', async () => {
    const { app } = await setup();
    for (const [method, url] of [
      ['PATCH', `/actions/${UNKNOWN_ID}`],
      ['POST', `/actions/${UNKNOWN_ID}/decision`],
    ] as const) {
      expectError(
        await app.inject({ method, url }),
        401,
        'unauthorized',
        "Code d'accès incorrect.",
      );
    }
  });

  it('refuses an identifier that is no uuid', async () => {
    const t = await setup();
    const message = "Identifiant d'action invalide.";
    expectError(await t.edit('42', { args: NOTE }), 400, 'invalid_request', message);
    expectError(await t.confirm('42'), 400, 'invalid_request', message);
  });

  it('answers 404 for an unknown action', async () => {
    const t = await setup();
    expectError(await t.edit(UNKNOWN_ID, { args: NOTE }), 404, 'not_found', 'Action introuvable.');
    expectError(await t.confirm(UNKNOWN_ID), 404, 'not_found', 'Action introuvable.');
    expectError(await t.cancel(UNKNOWN_ID), 404, 'not_found', 'Action introuvable.');
  });

  describe('PATCH /actions/:id', () => {
    it('takes new arguments, validated again by the tool, and rebuilds the card', async () => {
      const t = await setup();
      const { conversationId, action } = seedAction(t.db);
      const response = await t.edit(action.id, { args: { title: ' Marché ', body: 'Pommes.' } });

      expect(response.statusCode).toBe(200);
      const edited = actionSchema.parse(response.json());
      expect(edited).toEqual({
        ...action,
        args: { title: 'Marché', body: 'Pommes.' },
        proposal: { title: 'Note : Marché', detail: 'Pommes.' },
      });
      expect(response.json()).not.toHaveProperty('messageId');
      expect(await t.actionsOf(conversationId)).toEqual([undefined, [edited]]);
    });

    it('refuses arguments the tool rejects, changing nothing', async () => {
      const t = await setup();
      const { action } = seedAction(t.db);
      expectError(
        await t.edit(action.id, { args: { title: '', body: 'Pommes.' } }),
        400,
        'invalid_request',
        'Arguments invalides (title).',
      );
      expect(t.db.actions.get(action.id)?.args).toEqual(NOTE);
    });

    it.each([undefined, {}, { args: 'Marché' }, { args: ['Marché'] }])(
      'refuses a body without an object of arguments (%j)',
      async (payload) => {
        const t = await setup();
        const { action } = seedAction(t.db);
        expectError(
          await t.edit(action.id, payload),
          400,
          'invalid_request',
          'Arguments invalides.',
        );
      },
    );

    it('edits a failed action, which stays failed', async () => {
      const t = await setup();
      const { action } = seedAction(t.db, { title: `En ${TEST_OUTAGE_WORD}`, body: 'Lait.' });
      await t.confirm(action.id);
      const response = await t.edit(action.id, { args: NOTE });
      expect(response.statusCode).toBe(200);
      expect(actionSchema.parse(response.json())).toMatchObject({ state: 'failed', args: NOTE });
    });

    it.each(['done', 'cancelled'] as const)('refuses to edit an action %s', async (state) => {
      const t = await setup();
      const { action } = seedAction(t.db);
      await (state === 'done' ? t.confirm(action.id) : t.cancel(action.id));
      expectError(await t.edit(action.id, { args: NOTE }), 409, 'conflict', CONFLICTS[state]);
    });

    it('refuses an action whose tool is no longer offered', async () => {
      const plain = await buildTestApp();
      const { action } = seedAction(plain.db);
      expectError(
        await plain.app.inject({
          method: 'PATCH',
          url: `/actions/${action.id}`,
          headers: plain.authHeaders,
          payload: { args: NOTE },
        }),
        409,
        'conflict',
        "Cette action n'est plus disponible.",
      );
    });
  });

  describe('POST /actions/:id/decision', () => {
    it('confirms: runs the tool on the saved arguments, and answers with the action done', async () => {
      const run = vi.fn(() => Promise.resolve<ToolResult>({ ok: true, value: { label: 'Notée' } }));
      const t = await setup(run);
      const { conversationId, messageId, action } = seedAction(t.db);
      const response = await t.confirm(action.id);

      expect(response.statusCode).toBe(200);
      const done = { ...action, state: 'done', result: { label: 'Notée' } };
      expect(response.json()).toEqual(done);
      expect(run).toHaveBeenCalledOnce();
      const [args, context] = run.mock.calls[0] as unknown as [TestNote, ToolContext];
      expect(args).toEqual(NOTE);
      expect(context).toMatchObject({ db: t.db, conversationId, actions: { messageId } });
      expect(await t.actionsOf(conversationId)).toEqual([undefined, [done]]);
      expectError(await t.confirm(action.id), 409, 'conflict', CONFLICTS.done);
      expectError(await t.cancel(action.id), 409, 'conflict', CONFLICTS.done);
      expect(run).toHaveBeenCalledOnce();
    });

    it('keeps no result the app could not read', async () => {
      const t = await setup(() => Promise.resolve({ ok: true, value: { label: '' } }));
      const { action } = seedAction(t.db);
      expect((await t.confirm(action.id)).json()).toEqual({ ...action, state: 'done' });
    });

    it('fails when the service breaks down, and confirming again retries', async () => {
      const results: ToolResult[] = [
        { ok: false, error: 'Notebook unavailable.', outage: true },
        { ok: true, value: { label: 'Notée' } },
      ];
      const run = vi.fn(() => {
        const result = results.shift();
        if (result === undefined) throw new Error('No more results.');
        return Promise.resolve(result);
      });
      const t = await setup(run);
      const { action } = seedAction(t.db);

      expect((await t.confirm(action.id)).json()).toEqual({ ...action, state: 'failed' });
      expect((await t.confirm(action.id)).json()).toEqual({
        ...action,
        state: 'done',
        result: { label: 'Notée' },
      });
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('fails when the tool throws, keeping its message out of the answer', async () => {
      const t = await setup(() => Promise.reject(new Error('secret du propriétaire')));
      const { action } = seedAction(t.db);
      const response = await t.confirm(action.id);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ...action, state: 'failed' });
      expect(response.body).not.toContain('secret');
    });

    it('fails with the default run when the note names a breakdown', async () => {
      const t = await setup();
      const { action } = seedAction(t.db, { title: `En ${TEST_OUTAGE_WORD}`, body: 'Lait.' });
      expect(actionSchema.parse((await t.confirm(action.id)).json()).state).toBe('failed');
    });

    it('sends once at a time: a second confirmation during the run is refused', async () => {
      let finish: (result: ToolResult) => void = () => undefined;
      const run = vi.fn(
        () =>
          new Promise<ToolResult>((resolve) => {
            finish = resolve;
          }),
      );
      const t = await setup(run);
      const { action } = seedAction(t.db);

      const first = t.confirm(action.id);
      await vi.waitFor(() => {
        expect(run).toHaveBeenCalledOnce();
      });
      expect(t.db.actions.get(action.id)?.state).toBe('running');
      expectError(await t.confirm(action.id), 409, 'conflict', CONFLICTS.running);
      expectError(await t.cancel(action.id), 409, 'conflict', CONFLICTS.running);
      expectError(await t.edit(action.id, { args: NOTE }), 409, 'conflict', CONFLICTS.running);
      finish({ ok: true, value: { label: 'Notée' } });
      expect((await first).json()).toMatchObject({ state: 'done' });
      expect(run).toHaveBeenCalledOnce();
    });

    it('cancels a pending action, and a failed one, without running anything', async () => {
      const run = vi.fn(() =>
        Promise.resolve<ToolResult>({ ok: false, error: 'Down.', outage: true }),
      );
      const t = await setup(run);
      const pending = seedAction(t.db).action;
      expect((await t.cancel(pending.id)).json()).toEqual({ ...pending, state: 'cancelled' });
      expect(run).not.toHaveBeenCalled();
      expectError(await t.confirm(pending.id), 409, 'conflict', CONFLICTS.cancelled);
      expectError(await t.cancel(pending.id), 409, 'conflict', CONFLICTS.cancelled);

      const failed = seedAction(t.db).action;
      await t.confirm(failed.id);
      expect((await t.cancel(failed.id)).json()).toEqual({ ...failed, state: 'cancelled' });
    });

    it.each([undefined, {}, { decision: 'approve' }, { decision: true }])(
      'refuses a body without a known decision (%j)',
      async (payload) => {
        const t = await setup();
        const { action } = seedAction(t.db);
        expectError(
          await t.decide(action.id, payload),
          400,
          'invalid_request',
          'Décision invalide : confirm ou cancel.',
        );
        expect(t.db.actions.get(action.id)?.state).toBe('pending');
      },
    );

    it('refuses to confirm an action whose tool is no longer offered, leaving it pending', async () => {
      const plain = await buildTestApp();
      const { action } = seedAction(plain.db);
      expectError(
        await plain.app.inject({
          method: 'POST',
          url: `/actions/${action.id}/decision`,
          headers: plain.authHeaders,
          payload: { decision: 'confirm' },
        }),
        409,
        'conflict',
        "Cette action n'est plus disponible.",
      );
      expect(plain.db.actions.get(action.id)?.state).toBe('pending');
    });

    it('answers 404 when the conversation is deleted during the run', async () => {
      let finish: (result: ToolResult) => void = () => undefined;
      const run = vi.fn(
        () =>
          new Promise<ToolResult>((resolve) => {
            finish = resolve;
          }),
      );
      const t = await setup(run);
      const { conversationId, action } = seedAction(t.db);
      const response = t.confirm(action.id);
      await vi.waitFor(() => {
        expect(run).toHaveBeenCalledOnce();
      });
      t.db.conversations.remove(conversationId);
      finish({ ok: true, value: { label: 'Notée' } });
      expectError(await response, 404, 'not_found', 'Action introuvable.');
    });

    it('aborts a run on shutdown: the action fails, and the shutdown waits for it', async () => {
      let signal: AbortSignal | undefined;
      const run = vi.fn(
        (_note: TestNote, context: ToolContext) =>
          new Promise<ToolResult>(() => {
            signal = context.signal;
          }),
      );
      const t = await setup(run);
      const { action } = seedAction(t.db);
      const response = t.confirm(action.id);
      await vi.waitFor(() => {
        expect(run).toHaveBeenCalledOnce();
      });
      await t.app.close();
      expect(signal?.aborted).toBe(true);
      expect(t.db.actions.get(action.id)?.state).toBe('failed');
      await response.catch(() => undefined);
    });
  });

  it('passes a decision taken while the reply streams into its stream', async () => {
    const fakeTimers = manualTimers();
    const server = await startTestServer({
      extraTools: [createTestWriteTool()],
      fakeTimers,
    });
    const { id: conversationId } = server.db.conversations.create();
    server.fake.enqueueStream(
      {
        kind: 'toolCalls',
        calls: [{ name: TEST_WRITE_TOOL_NAME, arguments: JSON.stringify(NOTE) }],
      },
      { kind: 'stream', chunks: ['Confirme-la.'], firstChunkDelayMs: 1_000 },
    );
    const response = await fetch(`${server.url}/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { ...server.authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'Note les courses.' }),
    });
    const events = sseEvents(response);
    const seen: StreamEvent[] = [];
    let proposed: Action | undefined;
    while (proposed === undefined) {
      const next = await events.next();
      if (next.done === true) throw new Error('The stream ended before the proposal.');
      seen.push(next.value);
      if (next.value.type === 'action-proposed') proposed = next.value.action;
    }
    expect(proposed).toMatchObject({
      tool: TEST_WRITE_TOOL_NAME,
      state: 'pending',
      proposal: PROPOSAL,
    });

    const decision = await fetch(`${server.url}/actions/${proposed.id}/decision`, {
      method: 'POST',
      headers: { ...server.authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'confirm' }),
    });
    const done = actionSchema.parse(await decision.json());
    expect(done.state).toBe('done');
    await vi.waitFor(() => {
      expect(fakeTimers.pending()).toBe(1);
    });
    fakeTimers.advance(1_000);
    for await (const event of events) seen.push(event);

    expect(seen.filter((event) => event.type.startsWith('action-'))).toEqual([
      { type: 'action-proposed', action: proposed },
      { type: 'action-decided', action: { ...proposed, state: 'running' } },
      { type: 'action-decided', action: done },
    ]);
  });
});
