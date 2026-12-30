import type { Action, ActionState } from '@murphy/shared';

import type { ActionClient } from '../../src/api/actions';
import { ApiError } from '../../src/api/errors';
import { createActionCardHandlers, type ActionCardStore } from '../../src/state/actionCard';
import { onListsChanged } from '../../src/state/listsRefresh';
import { onMealsChanged } from '../../src/state/mealsRefresh';
import { createMessageStore } from '../../src/state/messages';
import { syncTrainingReview } from '../../src/reminders/app';
import { ACTION_ID, createdIssue, issueAction, listDeleteAction } from '../fakeServer';
import { MCP_ACTION_ID, mcpAction, mcpCard } from '../mcpFixtures';
import { planAction, planCard, planLine, planRecipe } from '../mealsFixtures';
import { manualTimers } from '../timers';
import { programCard, trainingAction, weekCard } from '../trainingCardFixtures';

jest.mock('../../src/reminders/app', () => ({
  ...jest.requireActual<typeof import('../../src/reminders/app')>('../../src/reminders/app'),
  syncTrainingReview: jest.fn(() => Promise.resolve()),
}));

const CONVERSATION_ID = '00000000-0000-4000-8000-0000000000c1';

const CODES = { 400: 'invalid_request', 404: 'not_found', 409: 'conflict' } as const;

/** The error the action client throws for an error answer of the server. */
function serverError(status: keyof typeof CODES, message: string): ApiError {
  return new ApiError({ kind: 'server', status, code: CODES[status], message });
}

function fakeClient() {
  return {
    editAction: jest.fn<
      ReturnType<ActionClient['editAction']>,
      Parameters<ActionClient['editAction']>
    >(),
    decideAction: jest.fn<
      ReturnType<ActionClient['decideAction']>,
      Parameters<ActionClient['decideAction']>
    >(),
  };
}

function setup() {
  const client = fakeClient();
  /** What the store shows of the decision under way when each call reaches it. */
  const sending = new Set<string>();
  /** The confirmations failed during a reply that the store keeps a mark of. */
  const confirmedDuringReply = new Set<string>();
  const events: string[] = [];
  /** Where the action stands on screen, once read again, and which action it is; unknown at
      first. */
  const shown: { state: ActionState | undefined; action: Action } = {
    state: undefined,
    action: issueAction(),
  };
  const store: jest.Mocked<ActionCardStore> = {
    shownAction: jest.fn<
      ReturnType<ActionCardStore['shownAction']>,
      Parameters<ActionCardStore['shownAction']>
    >(() => (shown.state === undefined ? undefined : { ...shown.action, state: shown.state })),
    applyAction: jest.fn<
      ReturnType<ActionCardStore['applyAction']>,
      Parameters<ActionCardStore['applyAction']>
    >(() => {
      events.push('apply');
    }),
    refreshActions: jest.fn<
      ReturnType<ActionCardStore['refreshActions']>,
      Parameters<ActionCardStore['refreshActions']>
    >(() => {
      events.push('refresh');
      return Promise.resolve('read');
    }),
    startSending: jest.fn<boolean, Parameters<ActionCardStore['startSending']>>((id) => {
      if (sending.has(id)) return false;
      sending.add(id);
      events.push('start');
      return true;
    }),
    endSending: jest.fn<
      ReturnType<ActionCardStore['endSending']>,
      Parameters<ActionCardStore['endSending']>
    >((id) => {
      sending.delete(id);
      events.push('end');
    }),
    conversationId: CONVERSATION_ID,
    startTurn: jest.fn<
      ReturnType<ActionCardStore['startTurn']>,
      Parameters<ActionCardStore['startTurn']>
    >(() => Promise.resolve(true)),
    startTurnAfterReply: jest.fn<
      ReturnType<ActionCardStore['startTurnAfterReply']>,
      Parameters<ActionCardStore['startTurnAfterReply']>
    >(),
    confirmedDuringReply: {
      mark: (id) => {
        confirmedDuringReply.add(id);
      },
      take: (id) => confirmedDuringReply.delete(id),
    },
  };
  const handlers = createActionCardHandlers(client, () => store);
  return { client, store, handlers, events, shown, confirmedDuringReply };
}

const ARGS = { kind: 'feature', title: 'feat(server): rappel du matin', body: 'Chaque matin.' };

describe('actions de la carte', () => {
  it('confirme : l’envoi est marqué dans le store, puis la carte montre l’action rendue', async () => {
    const { client, store, handlers, events } = setup();
    client.decideAction.mockImplementation(() => {
      events.push('request');
      return Promise.resolve(createdIssue());
    });

    await expect(handlers.confirm(ACTION_ID)).resolves.toEqual({ ok: true });

    expect(client.decideAction).toHaveBeenCalledWith(ACTION_ID, 'confirm');
    expect(store.startSending).toHaveBeenCalledWith(ACTION_ID, 'confirm');
    expect(store.applyAction).toHaveBeenCalledWith(createdIssue());
    expect(events).toEqual(['start', 'request', 'apply', 'end']);
  });

  it('annule : l’envoi est marqué, puis la carte montre l’action annulée', async () => {
    const { client, store, handlers } = setup();
    const cancelled = issueAction({ state: 'cancelled' });
    client.decideAction.mockResolvedValue(cancelled);

    await expect(handlers.cancel(ACTION_ID)).resolves.toEqual({ ok: true });

    expect(store.startSending).toHaveBeenCalledWith(ACTION_ID, 'cancel');
    expect(client.decideAction).toHaveBeenCalledWith(ACTION_ID, 'cancel');
    expect(store.applyAction).toHaveBeenCalledWith(cancelled);
    expect(store.endSending).toHaveBeenCalledWith(ACTION_ID);
  });

  it('deux appuis dans la même image : une seule décision part', async () => {
    const client = fakeClient();
    client.decideAction.mockResolvedValue(createdIssue());
    const store = createMessageStore({
      api: {
        listMessages: jest.fn(() => Promise.resolve([])),
        uploadPhoto: jest.fn(),
        stopReply: jest.fn(),
      },
      stream: {
        getSettings: () => ({ serverUrl: 'http://h:3000', accessToken: 'code-de-test' }),
        fetch: jest.fn(),
        sleep: () => Promise.resolve(),
        timers: manualTimers(),
      },
      timers: manualTimers(),
    });
    const handlers = createActionCardHandlers(client, () => store.getState());

    // Synchronous, before any render: the second press finds the first one under way.
    const first = handlers.confirm(ACTION_ID);
    const second = handlers.cancel(ACTION_ID);
    expect(store.getState().sendingActions).toEqual({ [ACTION_ID]: 'confirm' });
    await Promise.all([first, second]);

    expect(client.decideAction).toHaveBeenCalledTimes(1);
    expect(client.decideAction).toHaveBeenCalledWith(ACTION_ID, 'confirm');
    expect(store.getState().sendingActions).toEqual({});
  });

  it('modifie : la carte montre la proposition reconstruite par le serveur', async () => {
    const { client, store, handlers } = setup();
    const edited = issueAction({ args: ARGS });
    client.editAction.mockResolvedValue(edited);

    await expect(handlers.edit(ACTION_ID, ARGS)).resolves.toEqual({ ok: true });

    expect(client.editAction).toHaveBeenCalledWith(ACTION_ID, ARGS);
    expect(store.applyAction).toHaveBeenCalledWith(edited);
  });

  it('un refus 409 : le message du serveur, l’état relu, puis l’envoi fini', async () => {
    const { client, store, handlers, events } = setup();
    client.decideAction.mockRejectedValue(serverError(409, 'Cette action est déjà faite.'));

    await expect(handlers.confirm(ACTION_ID)).resolves.toEqual({
      ok: false,
      message: 'Cette action est déjà faite.',
      status: 409,
    });

    expect(store.applyAction).not.toHaveBeenCalled();
    expect(events).toEqual(['start', 'refresh', 'end']);
  });

  it.each<[string, Error]>([
    ['introuvable (404)', serverError(404, 'Action introuvable.')],
    ['injoignable', new TypeError('Network request failed')],
    ['délai dépassé', new ApiError({ kind: 'offline' })],
    ['réponse illisible', new ApiError({ kind: 'invalid-response' })],
  ])('un échec (%s) sur une décision ou une modification : l’état relu', async (_n, error) => {
    const { client, store, handlers } = setup();
    client.decideAction.mockRejectedValue(error);
    client.editAction.mockRejectedValue(error);

    await handlers.confirm(ACTION_ID);
    await handlers.edit(ACTION_ID, ARGS);

    expect(store.refreshActions).toHaveBeenCalledTimes(2);
  });

  it.each<ActionState>(['done', 'cancelled'])(
    'une panne, puis la relecture montre l’action %s : pas d’échec, la relecture dit la vraie issue',
    async (state) => {
      const { client, store, handlers, shown } = setup();
      client.decideAction.mockRejectedValue(new TypeError('Network request failed'));
      store.refreshActions.mockImplementation(() => {
        shown.state = state;
        return Promise.resolve('read');
      });

      await expect(handlers.confirm(ACTION_ID)).resolves.toEqual({ ok: true });
      expect(store.shownAction).toHaveBeenCalledWith(ACTION_ID);
    },
  );

  it('un échec dit l’état relu auquel il se rapporte : son message s’en va quand il change', async () => {
    const { client, store, handlers, shown } = setup();
    client.editAction.mockRejectedValue(serverError(409, 'Cette action n’attend plus.'));
    store.refreshActions.mockImplementation(() => {
      shown.state = 'running';
      return Promise.resolve('read');
    });

    await expect(handlers.edit(ACTION_ID, ARGS)).resolves.toEqual({
      ok: false,
      message: 'Cette action n’attend plus.',
      state: 'running',
      status: 409,
    });
  });

  it('pendant une réponse, la relecture attend sa fin : l’échec le dit, sans état relu', async () => {
    const { client, store, handlers, shown } = setup();
    shown.state = 'pending';
    client.editAction.mockRejectedValue(serverError(409, 'Cette action n’attend plus.'));
    store.refreshActions.mockResolvedValue('later');

    await expect(handlers.edit(ACTION_ID, ARGS)).resolves.toEqual({
      ok: false,
      message: 'Cette action n’attend plus.',
      readLater: true,
      status: 409,
    });
  });

  it('un refus 400 (secret, arguments invalides) : son message, rien n’est relu', async () => {
    const { client, store, handlers } = setup();
    client.editAction.mockRejectedValue(serverError(400, 'Arguments invalides (title).'));

    await expect(handlers.edit(ACTION_ID, ARGS)).resolves.toEqual({
      ok: false,
      message: 'Arguments invalides (title).',
      status: 400,
    });
    expect(store.refreshActions).not.toHaveBeenCalled();
  });

  it('une relecture en panne : son message, la marque gardée pour la prochaine relecture réussie (#371)', async () => {
    const { client, store, handlers, confirmedDuringReply, shown } = setup();
    shown.state = 'running';
    client.decideAction.mockRejectedValue(serverError(409, 'Cette action est déjà faite.'));
    store.refreshActions.mockResolvedValue('failed');

    await expect(handlers.confirm(ACTION_ID)).resolves.toEqual({
      ok: false,
      message: 'Cette action est déjà faite.',
      status: 409,
    });

    // Whether it went through stays unknown: the mark stays, a later read that succeeds does
    // what follows, once.
    expect(confirmedDuringReply.has(ACTION_ID)).toBe(true);
    expect(store.shownAction).not.toHaveBeenCalled();
  });

  it('un serveur injoignable : son message, sans détail de la requête', async () => {
    const { client, handlers } = setup();
    client.decideAction.mockRejectedValue(new TypeError('Network request failed'));

    await expect(handlers.cancel(ACTION_ID)).resolves.toEqual({
      ok: false,
      message: 'Murphy fait dodo : impossible de joindre le serveur.',
    });
  });
});

describe('la suppression d’une liste confirmée (#277)', () => {
  it('prévient les pages des listes une fois la liste supprimée', async () => {
    const listener = jest.fn();
    const stop = onListsChanged(listener);
    const { client, handlers } = setup();
    client.decideAction.mockResolvedValue(listDeleteAction({ state: 'done' }));

    await handlers.confirm(ACTION_ID);

    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it.each<[string, Error]>([
    ['une panne', new TypeError('Network request failed')],
    ['un refus 409', serverError(409, 'Cette action est déjà faite.')],
  ])(
    'prévient aussi quand la confirmation finit par %s mais que la relecture la trouve faite (#342)',
    async (_case, error) => {
      const listener = jest.fn();
      const stop = onListsChanged(listener);
      const { client, store, handlers, shown } = setup();
      client.decideAction.mockRejectedValue(error);
      store.refreshActions.mockImplementation(() => {
        shown.action = listDeleteAction();
        shown.state = 'done';
        return Promise.resolve('read');
      });

      await expect(handlers.confirm(ACTION_ID)).resolves.toEqual({ ok: true });

      expect(listener).toHaveBeenCalledTimes(1);
      stop();
    },
  );

  it('ne prévient pas quand la relecture trouve la suppression pas faite', async () => {
    const listener = jest.fn();
    const stop = onListsChanged(listener);
    const { client, store, handlers, shown } = setup();
    client.decideAction.mockRejectedValue(new TypeError('Network request failed'));
    store.refreshActions.mockImplementation(() => {
      shown.action = listDeleteAction();
      shown.state = 'pending';
      return Promise.resolve('read');
    });

    await handlers.confirm(ACTION_ID);

    expect(listener).not.toHaveBeenCalled();
    stop();
  });

  it('ne prévient pas pour une autre action, ni pour une suppression annulée', async () => {
    const listener = jest.fn();
    const stop = onListsChanged(listener);
    const { client, handlers } = setup();
    client.decideAction.mockResolvedValueOnce(createdIssue());
    client.decideAction.mockResolvedValueOnce(listDeleteAction({ state: 'cancelled' }));

    await handlers.confirm(ACTION_ID);
    await handlers.cancel(ACTION_ID);

    expect(listener).not.toHaveBeenCalled();
    stop();
  });
});

describe('« Créer le programme » validé (#357)', () => {
  const sync = jest.mocked(syncTrainingReview);

  beforeEach(() => {
    sync.mockClear();
  });

  it('programme aussitôt la notification du bilan de la semaine', async () => {
    const { client, handlers } = setup();
    client.decideAction.mockResolvedValue(trainingAction(programCard(), { state: 'done' }));

    await handlers.confirm(ACTION_ID);

    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('rien pour un programme annulé, ni pour une autre carte', async () => {
    const { client, handlers } = setup();
    client.decideAction.mockResolvedValueOnce(
      trainingAction(programCard(), { state: 'cancelled' }),
    );
    client.decideAction.mockResolvedValueOnce(trainingAction(weekCard(), { state: 'done' }));
    client.decideAction.mockResolvedValueOnce(createdIssue());

    await handlers.cancel(ACTION_ID);
    await handlers.confirm(ACTION_ID);
    await handlers.confirm(ACTION_ID);

    expect(sync).not.toHaveBeenCalled();
  });
});

describe('« Remplir la semaine » confirmée (#602)', () => {
  const card = planCard([planLine('2027-01-04', 'dinner', planRecipe(1, 'Pâtes au pesto'))]);

  it('prévient que la semaine a changé, pour réaligner les notifications de la Cuisine', async () => {
    const listener = jest.fn();
    const stop = onMealsChanged(listener);
    const { client, handlers } = setup();
    client.decideAction.mockResolvedValue(planAction(card, { state: 'done' }));

    await handlers.confirm(ACTION_ID);

    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('rien pour une semaine refusée, ni pour une autre carte', async () => {
    const listener = jest.fn();
    const stop = onMealsChanged(listener);
    const { client, handlers } = setup();
    client.decideAction.mockResolvedValueOnce(planAction(card, { state: 'cancelled' }));
    client.decideAction.mockResolvedValueOnce(createdIssue());

    await handlers.cancel(ACTION_ID);
    await handlers.confirm(ACTION_ID);

    expect(listener).not.toHaveBeenCalled();
    stop();
  });
});

describe('une carte d’un service décidée (#499)', () => {
  const TURN = { reason: 'action-decided', actionId: MCP_ACTION_ID } as const;

  it('fait poursuivre Murphy avec le résultat quand elle est faite, après la réponse en cours', async () => {
    const { client, handlers, store } = setup();
    client.decideAction.mockResolvedValue(mcpAction(mcpCard(), { state: 'done' }));

    await handlers.confirm(MCP_ACTION_ID);

    expect(store.startTurnAfterReply).toHaveBeenCalledTimes(1);
    expect(store.startTurnAfterReply).toHaveBeenCalledWith(CONVERSATION_ID, TURN);
    expect(store.startTurn).not.toHaveBeenCalled();
  });

  it('fait aussi raconter l’échec par Murphy', async () => {
    const { client, handlers, store } = setup();
    client.decideAction.mockResolvedValue(
      mcpAction(mcpCard(), { state: 'failed', failure: 'refused' }),
    );

    await handlers.confirm(MCP_ACTION_ID);

    expect(store.startTurnAfterReply).toHaveBeenCalledWith(CONVERSATION_ID, TURN);
  });

  it('rien pour une carte annulée, ni pour une carte faite d’un autre outil', async () => {
    const { client, handlers, store } = setup();
    client.decideAction.mockResolvedValueOnce(mcpAction(mcpCard(), { state: 'cancelled' }));
    client.decideAction.mockResolvedValueOnce(createdIssue());

    await handlers.cancel(MCP_ACTION_ID);
    await handlers.confirm(ACTION_ID);

    expect(store.startTurnAfterReply).not.toHaveBeenCalled();
  });
});

describe('une semaine validée (#337)', () => {
  it('lance le tour où Murphy propose ses séances dans l’agenda, dans la discussion de la carte', async () => {
    const { client, handlers, store } = setup();
    client.decideAction.mockResolvedValue(trainingAction(weekCard(), { state: 'done' }));

    await handlers.confirm(ACTION_ID);

    expect(store.startTurn).toHaveBeenCalledTimes(1);
    expect(store.startTurn).toHaveBeenCalledWith(CONVERSATION_ID, {
      reason: 'week-validated',
      actionId: ACTION_ID,
    });
  });

  it('lance aussi le tour quand la réponse s’est perdue mais que la relecture trouve la semaine validée (#364)', async () => {
    const { client, handlers, store, shown } = setup();
    client.decideAction.mockRejectedValue(serverError(409, 'Cette action est déjà faite.'));
    store.refreshActions.mockImplementation(() => {
      shown.action = trainingAction(weekCard());
      shown.state = 'done';
      return Promise.resolve('read');
    });

    await expect(handlers.confirm(ACTION_ID)).resolves.toEqual({ ok: true });

    expect(store.startTurn).toHaveBeenCalledTimes(1);
    expect(store.startTurn).toHaveBeenCalledWith(CONVERSATION_ID, {
      reason: 'week-validated',
      actionId: ACTION_ID,
    });
  });

  it('pas de tour quand la relecture trouve la semaine validée après une annulation', async () => {
    const { client, handlers, store, shown } = setup();
    client.decideAction.mockRejectedValue(serverError(409, 'Cette action est déjà faite.'));
    store.refreshActions.mockImplementation(() => {
      shown.action = trainingAction(weekCard());
      shown.state = 'done';
      return Promise.resolve('read');
    });

    await handlers.cancel(ACTION_ID);

    expect(store.startTurn).not.toHaveBeenCalled();
  });

  it('rien pour une semaine annulée ou en échec, ni pour une autre carte', async () => {
    const { client, handlers, store } = setup();
    client.decideAction.mockResolvedValueOnce(trainingAction(weekCard(), { state: 'cancelled' }));
    client.decideAction.mockResolvedValueOnce(trainingAction(weekCard(), { state: 'failed' }));
    client.decideAction.mockResolvedValueOnce(trainingAction(programCard(), { state: 'done' }));

    await handlers.cancel(ACTION_ID);
    await handlers.confirm(ACTION_ID);
    await handlers.confirm(ACTION_ID);

    expect(store.startTurn).not.toHaveBeenCalled();
  });
});

describe('une confirmation qui échoue pendant une réponse, faite en fait (#371)', () => {
  /** A failed confirmation during a reply: its read waits for the reply's end, kept here. */
  function duringReply(setupResult: ReturnType<typeof setup>): (() => void)[] {
    const waiting: (() => void)[] = [];
    setupResult.store.refreshActions.mockImplementation((afterRead) => {
      if (afterRead !== undefined) waiting.push(afterRead);
      return Promise.resolve('later');
    });
    setupResult.client.decideAction.mockRejectedValue(
      serverError(409, 'Cette action est déjà faite.'),
    );
    return waiting;
  }

  /** The reply ends: its read finds the action `state`, then calls what waited for it. */
  function replyEnds(
    { shown }: ReturnType<typeof setup>,
    waiting: (() => void)[],
    state: ActionState,
  ): void {
    shown.state = state;
    for (const afterRead of waiting.splice(0)) afterRead();
  }

  it('lance les suites une fois la réponse finie, si la relecture la trouve faite', async () => {
    const harness = setup();
    harness.shown.action = trainingAction(weekCard());
    const waiting = duringReply(harness);

    await expect(harness.handlers.confirm(ACTION_ID)).resolves.toMatchObject({ readLater: true });
    expect(harness.store.startTurn).not.toHaveBeenCalled();

    replyEnds(harness, waiting, 'done');
    expect(harness.store.startTurn).toHaveBeenCalledTimes(1);
    expect(harness.store.startTurn).toHaveBeenCalledWith(CONVERSATION_ID, {
      reason: 'week-validated',
      actionId: ACTION_ID,
    });
  });

  it('prévient aussi les pages des listes pour une suppression faite', async () => {
    const listener = jest.fn();
    const stop = onListsChanged(listener);
    const harness = setup();
    harness.shown.action = listDeleteAction();
    const waiting = duringReply(harness);

    await harness.handlers.confirm(ACTION_ID);
    replyEnds(harness, waiting, 'done');

    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('une seule fois, même après deux confirmations échouées', async () => {
    const harness = setup();
    harness.shown.action = trainingAction(weekCard());
    const waiting = duringReply(harness);

    await harness.handlers.confirm(ACTION_ID);
    await harness.handlers.confirm(ACTION_ID);
    replyEnds(harness, waiting, 'done');

    expect(harness.store.startTurn).toHaveBeenCalledTimes(1);
  });

  it('pas en double quand une confirmation suivante a réussi', async () => {
    const harness = setup();
    harness.shown.action = trainingAction(weekCard());
    const waiting = duringReply(harness);

    await harness.handlers.confirm(ACTION_ID);
    harness.client.decideAction.mockResolvedValueOnce(
      trainingAction(weekCard(), { state: 'done' }),
    );
    await harness.handlers.confirm(ACTION_ID);
    expect(harness.store.startTurn).toHaveBeenCalledTimes(1);
    replyEnds(harness, waiting, 'done');

    expect(harness.store.startTurn).toHaveBeenCalledTimes(1);
  });

  it('rien si la relecture la trouve toujours en attente', async () => {
    const harness = setup();
    harness.shown.action = trainingAction(weekCard());
    const waiting = duringReply(harness);

    await harness.handlers.confirm(ACTION_ID);
    replyEnds(harness, waiting, 'pending');

    expect(harness.store.startTurn).not.toHaveBeenCalled();
  });

  it('rien pour une annulation ou une modification, même si la relecture trouve l’action faite', async () => {
    const harness = setup();
    harness.shown.action = trainingAction(weekCard());
    const waiting = duringReply(harness);
    harness.client.editAction.mockRejectedValue(serverError(409, 'Cette action n’attend plus.'));

    await harness.handlers.cancel(ACTION_ID);
    await harness.handlers.edit(ACTION_ID, ARGS);
    replyEnds(harness, waiting, 'done');

    expect(harness.store.startTurn).not.toHaveBeenCalled();
  });
});
