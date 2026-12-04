import type { ActionClient } from '../../src/api/actions';
import { ApiError } from '../../src/api/errors';
import { createActionCardHandlers, type ActionCardStore } from '../../src/state/actionCard';
import { ACTION_ID, createdIssue, issueAction } from '../fakeServer';

const CODES = { 400: 'invalid_request', 404: 'not_found', 409: 'conflict' } as const;

/** The error the action client throws for an error answer of the server. */
function serverError(status: keyof typeof CODES, message: string): ApiError {
  return new ApiError({ kind: 'server', status, code: CODES[status], message });
}

function setup() {
  const client = {
    editAction: jest.fn<
      ReturnType<ActionClient['editAction']>,
      Parameters<ActionClient['editAction']>
    >(),
    decideAction: jest.fn<
      ReturnType<ActionClient['decideAction']>,
      Parameters<ActionClient['decideAction']>
    >(),
  };
  const store: jest.Mocked<ActionCardStore> = {
    applyAction: jest.fn(),
    refreshActions: jest.fn(() => Promise.resolve()),
  };
  const handlers = createActionCardHandlers(client, () => store);
  return { client, store, handlers };
}

const ARGS = { kind: 'feature', title: 'feat(server): rappel du matin', body: 'Chaque matin.' };

describe('actions de la carte', () => {
  it('confirme : la carte montre l’action rendue par le serveur', async () => {
    const { client, store, handlers } = setup();
    client.decideAction.mockResolvedValue(createdIssue());

    await expect(handlers.confirm(ACTION_ID)).resolves.toEqual({ ok: true });

    expect(client.decideAction).toHaveBeenCalledWith(ACTION_ID, 'confirm');
    expect(store.applyAction).toHaveBeenCalledWith(createdIssue());
    expect(store.refreshActions).not.toHaveBeenCalled();
  });

  it('annule : la carte montre l’action annulée', async () => {
    const { client, store, handlers } = setup();
    const cancelled = issueAction({ state: 'cancelled' });
    client.decideAction.mockResolvedValue(cancelled);

    await expect(handlers.cancel(ACTION_ID)).resolves.toEqual({ ok: true });

    expect(client.decideAction).toHaveBeenCalledWith(ACTION_ID, 'cancel');
    expect(store.applyAction).toHaveBeenCalledWith(cancelled);
  });

  it('modifie : la carte montre la proposition reconstruite par le serveur', async () => {
    const { client, store, handlers } = setup();
    const edited = issueAction({ args: ARGS });
    client.editAction.mockResolvedValue(edited);

    await expect(handlers.edit(ACTION_ID, ARGS)).resolves.toEqual({ ok: true });

    expect(client.editAction).toHaveBeenCalledWith(ACTION_ID, ARGS);
    expect(store.applyAction).toHaveBeenCalledWith(edited);
  });

  it('un refus 409 : le message du serveur, puis l’état de l’action relu', async () => {
    const { client, store, handlers } = setup();
    client.decideAction.mockRejectedValue(serverError(409, 'Cette action est déjà faite.'));

    await expect(handlers.confirm(ACTION_ID)).resolves.toEqual({
      ok: false,
      message: 'Cette action est déjà faite.',
    });

    expect(store.applyAction).not.toHaveBeenCalled();
    expect(store.refreshActions).toHaveBeenCalledTimes(1);
  });

  it('une action introuvable (404) : son message, et l’état relu', async () => {
    const { client, store, handlers } = setup();
    client.editAction.mockRejectedValue(serverError(404, 'Action introuvable.'));

    await expect(handlers.edit(ACTION_ID, ARGS)).resolves.toEqual({
      ok: false,
      message: 'Action introuvable.',
    });
    expect(store.refreshActions).toHaveBeenCalledTimes(1);
  });

  it('un refus 400 (secret, arguments invalides) : son message, rien n’est relu', async () => {
    const { client, store, handlers } = setup();
    client.editAction.mockRejectedValue(serverError(400, 'Arguments invalides (title).'));

    await expect(handlers.edit(ACTION_ID, ARGS)).resolves.toEqual({
      ok: false,
      message: 'Arguments invalides (title).',
    });
    expect(store.refreshActions).not.toHaveBeenCalled();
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
