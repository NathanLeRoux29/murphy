import {
  actionSchema,
  apiErrorSchema,
  messageListResponseSchema,
  type Action,
  type ActionProposal,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  buildTestApp,
  sseEvents,
  startTestServer,
  type TestAppOverrides,
} from '../../test/helpers.js';
import { manualTimers } from '../../test/timers.js';
import {
  createTestWriteTool,
  noteWriter,
  TEST_CHANGED_WORD,
  TEST_DISCONNECTED_WORD,
  TEST_GONE_WORD,
  TEST_OUTAGE_WORD,
  TEST_WRITE_TOOL_NAME,
  TestNotebook,
  type TestNote,
} from '../../test/testWriteTool.js';
import { shownAction } from '../db/actions.js';
import type { Db } from '../db/client.js';
import type { FastifyReply } from 'fastify';
import {
  PROPOSAL_TIMEOUT_MS,
  ProposalGone,
  ProposalRefusal,
  ProposalUnavailable,
} from '../tools/proposeAction.js';
import { clientGoneSignal } from './actions.js';
import type { Timers } from '../timers.js';
import type { ToolContext, ToolDefinition, ToolResult } from '../tools/registry.js';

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
async function setup(
  run?: (note: TestNote, context: ToolContext) => Promise<ToolResult>,
  overrides: TestAppOverrides = {},
) {
  const test = await buildTestApp({
    ...overrides,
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

    it('refuses to edit a failed action, whatever the arguments: its result is not confirmed', async () => {
      const t = await setup();
      const note = { title: `En ${TEST_OUTAGE_WORD}`, body: 'Lait.' };
      const { action } = seedAction(t.db, note);
      await t.confirm(action.id);
      const unconfirmed =
        "Le résultat de cette action n'est pas confirmé : annule-la, puis redemande-la si besoin.";
      expectError(await t.edit(action.id, { args: NOTE }), 409, 'conflict', unconfirmed);
      expectError(
        await t.edit(action.id, { args: { title: '', body: 'Pommes.' } }),
        409,
        'conflict',
        unconfirmed,
      );
      expect(t.db.actions.get(action.id)).toMatchObject({ state: 'failed', args: note });
    });

    it.each(['done', 'cancelled'] as const)('refuses to edit an action %s', async (state) => {
      const t = await setup();
      const { action } = seedAction(t.db);
      await (state === 'done' ? t.confirm(action.id) : t.cancel(action.id));
      expectError(await t.edit(action.id, { args: NOTE }), 409, 'conflict', CONFLICTS[state]);
    });

    it.each(['done', 'cancelled'] as const)(
      'refuses to edit an action %s before looking at the arguments',
      async (state) => {
        const t = await setup();
        const { action } = seedAction(t.db);
        await (state === 'done' ? t.confirm(action.id) : t.cancel(action.id));
        expectError(
          await t.edit(action.id, { args: { title: '', body: 'Pommes.' } }),
          409,
          'conflict',
          CONFLICTS[state],
        );
      },
    );

    /** The test write tool, its arguments holding a stamp the server fills, its card refusing « secret ». */
    async function stampedSetup() {
      const parameters = z.object({
        title: z.string().min(1),
        body: z.string(),
        stamp: z.string(),
      });
      const definition: ToolDefinition = {
        ...createTestWriteTool(),
        parameters,
        proposal: (args) => {
          const { title, body, stamp } = args as z.output<typeof parameters>;
          if (body.includes('secret')) throw new ProposalRefusal('Not proposed.', 'Texte refusé.');
          return { title, detail: `${body} (${stamp})` };
        },
        serverArgs: { key: 'stamp', collect: () => 'du serveur' },
      };
      const test = await buildTestApp({ extraTools: [definition] });
      const { action } = seedAction(test.db);
      test.db.actions.edit(action.id, {
        args: { ...NOTE, stamp: 'du serveur' },
        proposal: { title: NOTE.title, detail: `${NOTE.body} (du serveur)` },
      });
      const edit = (args: object) =>
        test.app.inject({
          method: 'PATCH',
          url: `/actions/${action.id}`,
          headers: test.authHeaders,
          payload: { args },
        });
      return { ...test, action, edit };
    }

    it('builds the card of an edit with the other proposals of its reply, its own among them', async () => {
      const seen: { ids: string[]; self: string | undefined }[] = [];
      const definition: ToolDefinition = {
        ...createTestWriteTool(),
        proposal: (args, context) => {
          seen.push({
            ids: (context.actions.proposedSoFar?.() ?? []).map(({ id }) => id),
            self: context.actionId,
          });
          const { title, body } = args as TestNote;
          return { title: `Note : ${title}`, detail: body };
        },
      };
      const test = await buildTestApp({ extraTools: [definition] });
      const { action, messageId } = seedAction(test.db);
      const second = test.db.actions.propose({
        messageId,
        tool: TEST_WRITE_TOOL_NAME,
        args: { title: 'Pain', body: 'Complet.' },
        proposal: { title: 'Note : Pain', detail: 'Complet.' },
      });
      const response = await test.app.inject({
        method: 'PATCH',
        url: `/actions/${action.id}`,
        headers: test.authHeaders,
        payload: { args: { title: 'Lait', body: 'Entier.' } },
      });
      expect(response.statusCode).toBe(200);
      expect(seen).toEqual([{ ids: [action.id, second.id], self: action.id }]);
    });

    it('answers with the message of a target no longer there, at an edit too', async () => {
      const t = await setup();
      const { action } = seedAction(t.db, {
        title: `En ${TEST_CHANGED_WORD} ${TEST_GONE_WORD}`,
        body: 'Lait.',
      });
      // The owner edits the title to the one the service no longer knows.
      expectError(
        await t.edit(action.id, {
          args: { title: `En ${TEST_GONE_WORD}`, body: 'Pommes.' },
        }),
        400,
        'invalid_request',
        "Ce que l'action visait n'est plus là.",
      );
      expect(t.db.actions.get(action.id)).toMatchObject({ state: 'pending' });
    });

    it('keeps the arguments the server filled, whatever the edit sends under their key', async () => {
      const t = await stampedSetup();
      for (const args of [
        { title: 'Marché', body: 'Pommes.', stamp: 'modifié' },
        { title: 'Marché', body: 'Pommes.' },
      ]) {
        const response = await t.edit(args);
        expect(response.statusCode).toBe(200);
        // The card says what the server filled; the app, which reads the arguments, never sees
        // the key the server owns (`hideArgKeys`).
        expect(actionSchema.parse(response.json())).toMatchObject({
          args: { title: 'Marché', body: 'Pommes.' },
          proposal: { title: 'Marché', detail: 'Pommes. (du serveur)' },
        });
        expect(t.db.actions.get(t.action.id)?.args).toMatchObject({ stamp: 'du serveur' });
      }
    });

    it('refuses arguments the card refuses, with its French message, changing nothing', async () => {
      const t = await stampedSetup();
      expectError(
        await t.edit({ title: 'Marché', body: 'Un secret.' }),
        400,
        'invalid_request',
        'Texte refusé.',
      );
      expect(t.db.actions.get(t.action.id)?.args).toEqual({ ...NOTE, stamp: 'du serveur' });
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

    /**
     * The test write tool, its card and its server arguments read from a service, awaited. The
     * action is seeded with the server arguments the tool filled at its proposal.
     */
    async function slowSetup({
      proposal,
      collect = () => Promise.resolve('du serveur'),
      timers,
    }: {
      proposal?: ToolDefinition['proposal'];
      collect?: NonNullable<ToolDefinition['serverArgs']>['collect'];
      timers?: Timers;
    } = {}) {
      const parameters = z.object({
        title: z.string().min(1),
        body: z.string(),
        stamp: z.string().optional(),
      });
      const definition: ToolDefinition = {
        ...createTestWriteTool(),
        parameters,
        proposal:
          proposal ??
          ((args) => {
            const { title, body, stamp } = args as z.output<typeof parameters>;
            return { title, detail: `${body} (${stamp ?? 'rien'})` };
          }),
        serverArgs: { key: 'stamp', collect },
      };
      const test = await startTestServer({
        extraTools: [definition],
        ...(timers === undefined ? {} : { timers }),
      });
      const { action } = seedAction(test.db, { ...NOTE, stamp: 'du serveur' } as TestNote);
      test.db.actions.edit(action.id, {
        args: { ...NOTE, stamp: 'du serveur' },
        proposal: { title: NOTE.title, detail: `${NOTE.body} (du serveur)` },
      });
      const edit = (args: object) =>
        test.app.inject({
          method: 'PATCH',
          url: `/actions/${action.id}`,
          headers: test.authHeaders,
          payload: { args },
        });
      return { ...test, action, edit };
    }

    it('rebuilds the card from a service the tool read again, awaited', async () => {
      const t = await slowSetup({
        proposal: async (args) => {
          const { title, body, stamp } = args as { title: string; body: string; stamp?: string };
          // Awaited: the route must hold the card for a service that answers late.
          await Promise.resolve();
          return { title, detail: `${body} (reçu : ${stamp ?? 'rien'})` };
        },
      });
      const response = await t.edit({ title: 'Marché', body: 'Pommes.' });

      expect(response.statusCode).toBe(200);
      expect(actionSchema.parse(response.json())).toMatchObject({
        args: { title: 'Marché', body: 'Pommes.' },
        proposal: { title: 'Marché', detail: 'Pommes. (reçu : du serveur)' },
      });
    });

    it('answers 503 unavailable, with the message of the tool, when the service the card reads is down', async () => {
      const t = await slowSetup({
        proposal: () => {
          throw new ProposalUnavailable(
            'Not proposed: the service is down. Nothing was done.',
            'Le service est en panne. Réessaie dans un instant.',
          );
        },
      });
      expectError(
        await t.edit({ title: 'Marché', body: 'Pommes.' }),
        503,
        'unavailable',
        'Le service est en panne. Réessaie dans un instant.',
      );
      expect(t.db.actions.get(t.action.id)?.state).toBe('pending');
      expect(t.db.actions.get(t.action.id)?.args).toEqual({ ...NOTE, stamp: 'du serveur' });
    });

    it('answers 503 unavailable once the deadline of the reading passed, without the tool ending', async () => {
      const fakeTimers = manualTimers();
      const t = await slowSetup({
        proposal: () => new Promise(() => undefined),
        timers: fakeTimers,
      });
      const editing = t.edit({ title: 'Marché', body: 'Pommes.' });
      // The route starts the deadline only once it reached the proposal.
      await vi.waitFor(() => {
        expect(fakeTimers.pending()).toBe(1);
      });
      fakeTimers.advance(PROPOSAL_TIMEOUT_MS);

      expectError(
        await editing,
        503,
        'unavailable',
        "Le service n'a pas répondu à temps. Réessaie dans un instant.",
      );
      expect(t.db.actions.get(t.action.id)?.state).toBe('pending');
      expect(t.db.actions.get(t.action.id)?.args).toEqual({ ...NOTE, stamp: 'du serveur' });
    });

    it('keeps no deadline timer once the card is rebuilt', async () => {
      const fakeTimers = manualTimers();
      const t = await slowSetup({ timers: fakeTimers });
      await t.edit({ title: 'Marché', body: 'Pommes.' });

      expect(fakeTimers.pending()).toBe(0);
    });

    it('refuses an edit whose action changed while the service was read', async () => {
      let go: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        go = resolve;
      });
      let entered = 0;
      const t = await slowSetup({
        proposal: async (args) => {
          entered += 1;
          // Only the first edit waits for its service; the second one goes through.
          if (entered === 1) await gate;
          const { title, body, stamp } = args as { title: string; body: string; stamp?: string };
          return { title, detail: `${body} (${stamp ?? 'rien'})` };
        },
      });
      // The first edit reads the action, then waits for its slow service.
      const first = t.edit({ title: 'Marché', body: 'Pommes.' });
      await vi.waitFor(() => {
        expect(entered).toBe(1);
      });
      // A second one goes through while the first one still waits.
      const second = await t.edit({ title: 'Poires', body: 'Poires.' });
      expect(second.statusCode).toBe(200);
      go();

      expectError(
        await first,
        409,
        'conflict',
        'Cette action a changé pendant la lecture du service. Réessaie.',
      );
      expect(t.db.actions.get(t.action.id)).toMatchObject({
        state: 'pending',
        args: { title: 'Poires', body: 'Poires.', stamp: 'du serveur' },
      });
    });

    it('stops reading the service when the client leaves, and keeps the action pending', async () => {
      const seen: AbortSignal[] = [];
      const t = await slowSetup({
        proposal: (_args, context) =>
          new Promise<ActionProposal>((_resolve, reject) => {
            seen.push(context.signal);
            context.signal.addEventListener(
              'abort',
              () => {
                reject(new Error('left'));
              },
              { once: true },
            );
          }),
      });
      const client = new AbortController();
      const response = fetch(`${t.url}/actions/${t.action.id}`, {
        method: 'PATCH',
        headers: { ...t.authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ args: { title: 'Marché', body: 'Pommes.' } }),
        signal: client.signal,
      }).catch(() => undefined);
      await vi.waitFor(() => {
        expect(seen).toHaveLength(1);
      });
      client.abort();
      await vi.waitFor(() => {
        expect(seen[0]?.aborted).toBe(true);
      });
      await response;

      expect(t.db.actions.get(t.action.id)?.state).toBe('pending');
      expect(t.db.actions.get(t.action.id)?.args).toEqual({ ...NOTE, stamp: 'du serveur' });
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
      expect(context).toMatchObject({
        db: t.db,
        conversationId,
        actions: { messageId },
        // Its idempotency key: the same on every attempt.
        actionId: action.id,
      });
      expect(await t.actionsOf(conversationId)).toEqual([undefined, [done]]);
      expectError(await t.confirm(action.id), 409, 'conflict', CONFLICTS.done);
      expectError(await t.cancel(action.id), 409, 'conflict', CONFLICTS.done);
      expect(run).toHaveBeenCalledOnce();
    });

    it('lets the run go on when the client leaves during it: the action is not done before, done after', async () => {
      const held: { finish: (result: ToolResult) => void; signal?: AbortSignal } = {
        finish: () => undefined,
      };
      const run = vi.fn(
        (_note: TestNote, context: ToolContext) =>
          new Promise<ToolResult>((resolve) => {
            held.signal = context.signal;
            held.finish = resolve;
          }),
      );
      const t = await startTestServer({ extraTools: [createTestWriteTool({ run })] });
      const { action } = seedAction(t.db);
      const client = new AbortController();
      const response = fetch(`${t.url}/actions/${action.id}/decision`, {
        method: 'POST',
        headers: { ...t.authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'confirm' }),
        signal: client.signal,
      }).catch(() => 'gone');
      await vi.waitFor(() => {
        expect(run).toHaveBeenCalledOnce();
      });
      client.abort();
      // The confirmation is asynchronous: the run is the server's own, the client's departure
      // does not cut it short, and the action is not said done while it goes on.
      expect(held.signal?.aborted).toBe(false);
      expect(t.db.actions.get(action.id)?.state).toBe('running');
      held.finish({ ok: true, value: { label: 'Notée' } });
      await vi.waitFor(() => {
        expect(t.db.actions.get(action.id)).toMatchObject({
          state: 'done',
          result: { label: 'Notée' },
        });
      });
      await response;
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

    it.each(['outage', 'disconnected', 'changed', 'gone'] as const)(
      'records the reason of a failure, shows it in the messages, and clears it at the next attempt: %s',
      async (failure) => {
        const results: ToolResult[] = [
          { ok: false, error: 'Down.', failure },
          { ok: true, value: { label: 'Notée' } },
        ];
        const run = vi.fn(() => {
          const result = results.shift();
          if (result === undefined) throw new Error('No more results.');
          return Promise.resolve(result);
        });
        const t = await setup(run);
        const { conversationId, action } = seedAction(t.db);

        expect((await t.confirm(action.id)).json()).toEqual({
          ...action,
          state: 'failed',
          failure,
        });
        expect(await t.actionsOf(conversationId)).toEqual([
          undefined,
          [{ ...action, state: 'failed', failure }],
        ]);
        // A new attempt knows no reason, whatever it ends with.
        expect((await t.confirm(action.id)).json()).toEqual({
          ...action,
          state: 'done',
          result: { label: 'Notée' },
        });
        expect(await t.actionsOf(conversationId)).toEqual([
          undefined,
          [{ ...action, state: 'done', result: { label: 'Notée' } }],
        ]);
      },
    );

    it('carries the flag of an action half done to the app, and drops it at the next attempt', async () => {
      const results: ToolResult[] = [
        { ok: false, error: 'Down.', failure: 'outage', halfDone: true },
        { ok: true, value: { label: 'Notée' } },
      ];
      const run = vi.fn(() => {
        const result = results.shift();
        if (result === undefined) throw new Error('No more results.');
        return Promise.resolve(result);
      });
      const t = await setup(run);
      const { conversationId, action } = seedAction(t.db);

      expect((await t.confirm(action.id)).json()).toEqual({
        ...action,
        state: 'failed',
        failure: 'outage',
        halfDone: true,
      });
      expect(await t.actionsOf(conversationId)).toEqual([
        undefined,
        [{ ...action, state: 'failed', failure: 'outage', halfDone: true }],
      ]);
      // A new attempt starts from a clean state, whatever it ends with.
      expect((await t.confirm(action.id)).json()).toEqual({
        ...action,
        state: 'done',
        result: { label: 'Notée' },
      });
      expect(await t.actionsOf(conversationId)).toEqual([
        undefined,
        [{ ...action, state: 'done', result: { label: 'Notée' } }],
      ]);
    });

    it('keeps the flag of an action half done when a retry fails before the cut', async () => {
      const results: ToolResult[] = [
        { ok: false, error: 'Down.', failure: 'outage', halfDone: true },
        { ok: false, error: 'Down again.', failure: 'outage' },
      ];
      const run = vi.fn(() => {
        const result = results.shift();
        if (result === undefined) throw new Error('No more results.');
        return Promise.resolve(result);
      });
      const t = await setup(run);
      const { conversationId, action } = seedAction(t.db);

      expect((await t.confirm(action.id)).json()).toEqual({
        ...action,
        state: 'failed',
        failure: 'outage',
        halfDone: true,
      });
      // The second attempt stopped before the cut the flag tells of: it is still there.
      expect((await t.confirm(action.id)).json()).toEqual({
        ...action,
        state: 'failed',
        failure: 'outage',
        halfDone: true,
      });
      expect(await t.actionsOf(conversationId)).toEqual([
        undefined,
        [{ ...action, state: 'failed', failure: 'outage', halfDone: true }],
      ]);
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

    it.each([
      [TEST_OUTAGE_WORD, 'outage'],
      [TEST_DISCONNECTED_WORD, 'disconnected'],
      [TEST_CHANGED_WORD, 'changed'],
    ] as const)(
      'fails once per action, with the reason its title names: %s',
      async (word, failure) => {
        const t = await setup();
        const { action } = seedAction(t.db, { title: `En ${word}`, body: 'Lait.' });

        expect((await t.confirm(action.id)).json()).toMatchObject({ state: 'failed', failure });
        // The next attempt goes through: the reason was for that attempt alone.
        expect((await t.confirm(action.id)).json()).toMatchObject({ state: 'done' });
      },
    );

    it('fails gone, every time, for a note that is no longer there', async () => {
      const t = await setup();
      const { action } = seedAction(t.db, { title: `En ${TEST_GONE_WORD}`, body: 'Lait.' });

      expect((await t.confirm(action.id)).json()).toMatchObject({
        state: 'failed',
        failure: 'gone',
      });
      expect((await t.confirm(action.id)).json()).toMatchObject({
        state: 'failed',
        failure: 'gone',
      });
    });

    it('fails refused, with why, and refuses to run it again: it may only be cancelled', async () => {
      const run = vi.fn(() =>
        Promise.resolve<ToolResult>({
          ok: false,
          error: 'Gmail refused the sending.',
          failure: 'refused',
          refusal: 'sending_limit',
        }),
      );
      const t = await setup(run);
      const { action, conversationId } = seedAction(t.db);

      const refused = actionSchema.parse((await t.confirm(action.id)).json());
      expect(refused).toMatchObject({
        state: 'failed',
        failure: 'refused',
        refusal: 'sending_limit',
      });
      expect((await t.actionsOf(conversationId))[1]?.[0]).toMatchObject({
        failure: 'refused',
        refusal: 'sending_limit',
      });
      // « Réessayer » of an older app: refused, nothing run again.
      expectError(
        await t.confirm(action.id),
        409,
        'conflict',
        'Gmail a refusé cet envoi : il ne peut pas être réessayé.',
      );
      expect(run).toHaveBeenCalledTimes(1);
      expect(actionSchema.parse((await t.cancel(action.id)).json())).toEqual({
        ...action,
        state: 'cancelled',
      });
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
          'Décision invalide : confirm, cancel ou review.',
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

    it('refuses to delete the conversation during the run: the tool may have written', async () => {
      let finish: (result: ToolResult) => void = () => undefined;
      const run = vi.fn(
        () =>
          new Promise<ToolResult>((resolve) => {
            finish = resolve;
          }),
      );
      const t = await setup(run);
      const { conversationId, action } = seedAction(t.db);
      const remove = () =>
        t.app.inject({
          method: 'DELETE',
          url: `/conversations/${conversationId}`,
          headers: t.authHeaders,
        });
      const response = t.confirm(action.id);
      await vi.waitFor(() => {
        expect(run).toHaveBeenCalledOnce();
      });

      expectError(
        await remove(),
        409,
        'conflict',
        "Une action de cette conversation est en cours. Réessaie une fois qu'elle est terminée.",
      );
      finish({ ok: true, value: { label: 'Notée' } });
      expect((await response).json()).toMatchObject({ state: 'done', result: { label: 'Notée' } });
      expect((await remove()).statusCode).toBe(204);
    });

    it('retries with the same idempotency key: a note written before a failure is not written again', async () => {
      const notebook = new TestNotebook();
      const write = noteWriter(notebook);
      const keys: (string | undefined)[] = [];
      const t = await setup(async (note, context) => {
        keys.push(context.actionId);
        const result = await write(note, context);
        // The first attempt writes, then its answer is lost: the action fails.
        if (keys.length === 1) throw new Error('Réponse perdue.');
        return result;
      });
      const { action } = seedAction(t.db);

      expect((await t.confirm(action.id)).json()).toMatchObject({ state: 'failed' });
      expect(notebook.size).toBe(1);
      expect((await t.confirm(action.id)).json()).toEqual({
        ...action,
        state: 'done',
        result: { label: 'Note « Courses » enregistrée' },
      });
      expect(keys).toEqual([action.id, action.id]);
      expect(notebook.size).toBe(1);
    });

    /** A run that ends when the test says so, and the signal it got. */
    function heldRun() {
      const held: { finish: (result: ToolResult) => void; signal?: AbortSignal } = {
        finish: () => undefined,
      };
      const run = vi.fn(
        (_note: TestNote, context: ToolContext) =>
          new Promise<ToolResult>((resolve) => {
            held.signal = context.signal;
            held.finish = resolve;
          }),
      );
      return { held, run };
    }

    it('lets a run end on its own on shutdown: its result is saved, nothing aborted', async () => {
      const { held, run } = heldRun();
      const fakeTimers = manualTimers();
      const t = await setup(run, { timers: fakeTimers });
      const { action } = seedAction(t.db);
      const response = t.confirm(action.id);
      await vi.waitFor(() => {
        expect(run).toHaveBeenCalledOnce();
      });

      const closing = t.app.close();
      await vi.waitFor(() => {
        expect(fakeTimers.pending()).toBe(1);
      });
      fakeTimers.advance(9_999);
      expect(held.signal?.aborted).toBe(false);
      held.finish({ ok: true, value: { label: 'Notée' } });
      await closing;

      expect(held.signal?.aborted).toBe(false);
      expect(t.db.actions.get(action.id)).toMatchObject({
        state: 'done',
        result: { label: 'Notée' },
      });
      await response.catch(() => undefined);
    });

    it('aborts a run still going after ten seconds of shutdown: the action fails, saved before the database closes', async () => {
      const { held, run } = heldRun();
      const fakeTimers = manualTimers();
      const t = await setup(run, { timers: fakeTimers });
      const { action } = seedAction(t.db);
      const response = t.confirm(action.id);
      await vi.waitFor(() => {
        expect(run).toHaveBeenCalledOnce();
      });

      const closing = t.app.close();
      await vi.waitFor(() => {
        expect(fakeTimers.pending()).toBe(1);
      });
      fakeTimers.advance(10_000);
      await closing;
      // As in production (`start.ts`), the database closes as soon as the app has: what the
      // action holds then is what the server keeps, and nothing writes to it afterwards.
      const stateAtClose = t.db.actions.get(action.id)?.state;
      t.db.close();

      expect(held.signal?.aborted).toBe(true);
      expect(stateAtClose).toBe('failed');
      await response.catch(() => undefined);
    });
  });

  describe('POST /actions/:id/decision review', () => {
    /** The note of a review setup, whose title makes the default run fail of the reason changed. */
    const REVIEW_NOTE: TestNote = { title: `En ${TEST_CHANGED_WORD}`, body: 'Lait.' };

    /**
     * The app with the test tool, its server arguments counted at each collection, and an action
     * failed of the reason `changed`.
     */
    async function reviewSetup({
      proposal,
      collect,
      timers,
    }: {
      proposal?: ToolDefinition['proposal'];
      collect?: NonNullable<ToolDefinition['serverArgs']>['collect'];
      timers?: Timers;
    } = {}) {
      let collectCalls = 0;
      const parameters = z.object({
        title: z.string().min(1),
        body: z.string(),
        stamp: z.string().optional(),
      });
      const definition: ToolDefinition = {
        ...createTestWriteTool(),
        parameters,
        proposal:
          proposal ??
          ((args) => {
            const { title, body, stamp } = args as z.output<typeof parameters>;
            return { title, detail: `${body} (${stamp ?? 'rien'})` };
          }),
        serverArgs: {
          key: 'stamp',
          collect:
            collect ??
            (() => {
              collectCalls += 1;
              return `du serveur ${String(collectCalls)}`;
            }),
        },
      };
      const test = await startTestServer({
        extraTools: [definition],
        ...(timers === undefined ? {} : { timers }),
      });
      const { conversationId, action: pending } = seedAction(test.db, REVIEW_NOTE);
      // What the server filled at the proposal, as it stands when the review starts.
      test.db.actions.edit(pending.id, {
        args: { ...REVIEW_NOTE, stamp: 'lu avant' },
        proposal: { title: REVIEW_NOTE.title, detail: `${REVIEW_NOTE.body} (lu avant)` },
      });
      const decided = await test.app.inject({
        method: 'POST',
        url: `/actions/${pending.id}/decision`,
        headers: test.authHeaders,
        payload: { decision: 'confirm' },
      });
      const failed = actionSchema.parse(decided.json());
      if (failed.state !== 'failed' || failed.failure !== 'changed') {
        throw new Error('The action did not fail of the reason changed.');
      }
      const decide = (id: string, decision: string) =>
        test.app.inject({
          method: 'POST',
          url: `/actions/${id}/decision`,
          headers: test.authHeaders,
          payload: { decision },
        });
      const actionsOf = async (conversationId: string) => {
        const response = await test.app.inject({
          method: 'GET',
          url: `/conversations/${conversationId}/messages`,
          headers: test.authHeaders,
        });
        return messageListResponseSchema.parse(response.json()).messages.map((m) => m.actions);
      };
      return {
        ...test,
        conversationId,
        action: failed,
        review: () => decide(pending.id, 'review'),
        confirm: (id: string) => decide(id, 'confirm'),
        actionsOf,
      };
    }

    it('reopens it: pending again, the server arguments collected anew, the card built again', async () => {
      const t = await reviewSetup();
      const response = await t.review();

      expect(response.statusCode).toBe(200);
      const reviewed = actionSchema.parse(response.json());
      expect(reviewed).toMatchObject({
        state: 'pending',
        // The app reads the arguments without the key the server owns.
        args: { ...REVIEW_NOTE },
        proposal: { title: REVIEW_NOTE.title, detail: `${REVIEW_NOTE.body} (du serveur 1)` },
      });
      expect(reviewed.failure).toBeUndefined();
      expect(await t.actionsOf(t.conversationId)).toEqual([undefined, [reviewed]]);
      // The owner decides again on what the service says now: the retry goes through.
      expect((await t.confirm(reviewed.id)).json()).toMatchObject({ state: 'done' });
    });

    it('refuses to review an action that is not failed of the reason changed', async () => {
      const t = await setup();
      const pending = seedAction(t.db).action;
      expectError(
        await t.decide(pending.id, { decision: 'review' }),
        409,
        'conflict',
        'Cette action attend encore ta décision.',
      );
      expect((await t.confirm(pending.id)).json()).toMatchObject({ state: 'done' });
      expectError(
        await t.decide(pending.id, { decision: 'review' }),
        409,
        'conflict',
        'Cette action est déjà faite.',
      );

      const failedOutage = seedAction(t.db, {
        title: `En ${TEST_OUTAGE_WORD}`,
        body: 'Lait.',
      }).action;
      await t.confirm(failedOutage.id);
      expectError(
        await t.decide(failedOutage.id, { decision: 'review' }),
        409,
        'conflict',
        "Cette action n'est pas en échec d'un changement.",
      );
      expect((await t.cancel(failedOutage.id)).json()).toMatchObject({ state: 'cancelled' });
      expectError(
        await t.decide(failedOutage.id, { decision: 'review' }),
        409,
        'conflict',
        'Cette action est annulée.',
      );
    });

    it('answers 404 for an unknown action', async () => {
      const t = await setup();
      expectError(
        await t.decide(UNKNOWN_ID, { decision: 'review' }),
        404,
        'not_found',
        'Action introuvable.',
      );
    });

    it('refuses a review while the action runs: one decision at a time', async () => {
      let finish: (result: ToolResult) => void = () => undefined;
      const run = vi.fn(
        () =>
          new Promise<ToolResult>((resolve) => {
            finish = resolve;
          }),
      );
      const t = await setup(run);
      const { action } = seedAction(t.db);
      const confirming = t.confirm(action.id);
      await vi.waitFor(() => {
        expect(run).toHaveBeenCalledOnce();
      });

      expectError(
        await t.decide(action.id, { decision: 'review' }),
        409,
        'conflict',
        CONFLICTS.running,
      );
      finish({ ok: true, value: { label: 'Notée' } });
      expect((await confirming).json()).toMatchObject({ state: 'done' });
      // Only the confirmation carried the action out.
      expect(run).toHaveBeenCalledOnce();
    });

    it('lets a confirmation win over a review still reading its service', async () => {
      let go: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        go = resolve;
      });
      let entered = 0;
      const t = await reviewSetup({
        proposal: async (args) => {
          entered += 1;
          // Only the review waits for its service.
          if (entered === 1) await gate;
          const { title, body, stamp } = args as {
            title: string;
            body: string;
            stamp?: string;
          };
          return { title, detail: `${body} (${stamp ?? 'rien'})` };
        },
      });
      const reviewing = t.review();
      await vi.waitFor(() => {
        expect(entered).toBe(1);
      });
      // The owner confirms while the review still reads: the confirmation wins, the run happens
      // once, and the review finds an action no longer failed of the reason changed.
      expect((await t.confirm(t.action.id)).json()).toMatchObject({ state: 'done' });
      go();

      expectError(
        await reviewing,
        409,
        'conflict',
        "Cette action a changé d'état pendant la relecture. Réessaie.",
      );
      expect(t.db.actions.get(t.action.id)).toMatchObject({ state: 'done' });
    });

    it('answers 503 unavailable when the service cannot be read, and keeps the action as it was', async () => {
      const t = await reviewSetup({
        proposal: () => {
          throw new ProposalUnavailable(
            'Not proposed: the service is down. Nothing was done.',
            'Le service est en panne. Réessaie dans un instant.',
          );
        },
      });
      expectError(
        await t.review(),
        503,
        'unavailable',
        'Le service est en panne. Réessaie dans un instant.',
      );
      expect(t.db.actions.get(t.action.id)).toMatchObject({ state: 'failed', failure: 'changed' });
      expect(t.db.actions.get(t.action.id)?.args).toEqual({ ...REVIEW_NOTE, stamp: 'lu avant' });
    });

    it('keeps the action failed of the reason gone when the tool says the target is no longer there', async () => {
      const t = await reviewSetup({
        proposal: () => {
          throw new ProposalGone(
            'Not proposed: what the action acts on is no longer there.',
            "Cet événement n'est plus dans ton agenda.",
          );
        },
      });
      const response = await t.review();

      expect(response.statusCode).toBe(200);
      expect(actionSchema.parse(response.json())).toMatchObject({
        state: 'failed',
        failure: 'gone',
      });
      expect(t.db.actions.get(t.action.id)).toMatchObject({ state: 'failed', failure: 'gone' });
      expect(await t.actionsOf(t.conversationId)).toEqual([
        undefined,
        [{ ...t.action, failure: 'gone' }],
      ]);
    });

    it('refuses to review an action whose tool is no longer offered', async () => {
      const plain = await buildTestApp();
      const { action } = seedAction(plain.db);
      plain.db.actions.start(action.id);
      plain.db.actions.finish(action.id, { state: 'failed', failure: 'changed' });
      expectError(
        await plain.app.inject({
          method: 'POST',
          url: `/actions/${action.id}/decision`,
          headers: plain.authHeaders,
          payload: { decision: 'review' },
        }),
        409,
        'conflict',
        "Cette action n'est plus disponible.",
      );
    });

    it('answers 503 unavailable once the deadline of the review passed, without the tool ending', async () => {
      const fakeTimers = manualTimers();
      const t = await reviewSetup({
        proposal: () => new Promise<ActionProposal>(() => undefined),
        timers: fakeTimers,
      });
      const reviewing = t.review();
      // The route starts the deadline only once it reached the proposal.
      await vi.waitFor(() => {
        expect(fakeTimers.pending()).toBe(1);
      });
      fakeTimers.advance(PROPOSAL_TIMEOUT_MS);

      expectError(
        await reviewing,
        503,
        'unavailable',
        "Le service n'a pas répondu à temps. Réessaie dans un instant.",
      );
      expect(t.db.actions.get(t.action.id)).toMatchObject({ state: 'failed', failure: 'changed' });
    });

    it('passes a review taken while the reply streams into its stream', async () => {
      const fakeTimers = manualTimers();
      const server = await startTestServer({
        extraTools: [createTestWriteTool()],
        fakeTimers,
      });
      const { id: conversationId } = server.db.conversations.create();
      const changedNote = { ...NOTE, title: `En ${TEST_CHANGED_WORD}` };
      server.fake.enqueueStream(
        {
          kind: 'toolCalls',
          calls: [{ name: TEST_WRITE_TOOL_NAME, arguments: JSON.stringify(changedNote) }],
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

      const decide = async (decision: string) => {
        const decided = await fetch(`${server.url}/actions/${proposed.id}/decision`, {
          method: 'POST',
          headers: { ...server.authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ decision }),
        });
        return actionSchema.parse(await decided.json());
      };
      expect((await decide('confirm')).state).toBe('failed');
      const reviewed = await decide('review');
      expect(reviewed.state).toBe('pending');
      expect((await decide('confirm')).state).toBe('done');
      await vi.waitFor(() => {
        expect(fakeTimers.pending()).toBe(1);
      });
      fakeTimers.advance(1_000);
      for await (const event of events) seen.push(event);

      expect(seen.filter((event) => event.type.startsWith('action-'))).toEqual([
        { type: 'action-proposed', action: proposed },
        { type: 'action-decided', action: { ...proposed, state: 'running' } },
        { type: 'action-decided', action: { ...proposed, state: 'failed', failure: 'changed' } },
        { type: 'action-decided', action: reviewed },
        { type: 'action-decided', action: { ...reviewed, state: 'running' } },
        {
          type: 'action-decided',
          action: {
            ...reviewed,
            state: 'done',
            result: { label: `Note « En ${TEST_CHANGED_WORD} » enregistrée` },
          },
        },
      ]);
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

describe('clientGoneSignal', () => {
  /** The slice of a reply that `clientGoneSignal` watches. */
  function reply(destroyed: boolean): FastifyReply {
    return { raw: { destroyed, once: vi.fn() } } as unknown as FastifyReply;
  }

  it('stops at once when the client is already gone', () => {
    const signal = clientGoneSignal(reply(true));
    expect(signal.aborted).toBe(true);
  });

  it('waits for the client while it is still there', () => {
    const raw = { destroyed: false, once: vi.fn() };
    const signal = clientGoneSignal({ raw } as unknown as FastifyReply);
    expect(signal.aborted).toBe(false);
    // The leaving is watched on the response, never on the request.
    expect(raw.once).toHaveBeenCalledWith('close', expect.any(Function));
  });
});
