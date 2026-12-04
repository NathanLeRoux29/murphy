import type { ServerMessage } from '../../src/api/client';
import { ApiError, type ApiFailure } from '../../src/api/errors';
import {
  createCitedConversationStore,
  type CitedConversationDeps,
} from '../../src/state/citedConversations';
import { CONVERSATION_ID, conversationSource } from '../fakeServer';

const cited = conversationSource(1);

/** Settled from outside: the test decides when the server answers. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(answer: () => Promise<ServerMessage[]>, current: string | null = CONVERSATION_ID) {
  let onScreen = current;
  const deps = {
    api: { listMessages: jest.fn(answer) },
    currentConversation: () => onScreen,
    navigate: jest.fn(),
    onFailure: jest.fn(),
    onSuccess: jest.fn(),
  } satisfies CitedConversationDeps;
  const store = createCitedConversationStore(deps);
  return {
    store,
    deps,
    leaveTo: (id: string | null) => {
      onScreen = id;
    },
  };
}

function failing(failure: ApiFailure) {
  return () => Promise.reject(new ApiError(failure));
}

describe('ouvrir une discussion citée', () => {
  it('vérifie qu’elle existe, puis l’ouvre au message cité, avec retour à la discussion de départ', async () => {
    const { store, deps } = setup(() => Promise.resolve([]));

    await store.getState().open(cited);

    expect(deps.api.listMessages).toHaveBeenCalledWith(cited.conversationId);
    expect(deps.navigate).toHaveBeenCalledWith({
      id: cited.conversationId,
      message: cited.messageId,
      from: CONVERSATION_ID,
    });
    expect(deps.onSuccess).toHaveBeenCalled();
    expect(store.getState().deleted.size).toBe(0);
  });

  it('sans discussion de départ, ou depuis la discussion citée elle-même, n’ajoute pas de retour', async () => {
    for (const current of [null, cited.conversationId]) {
      const { store, deps } = setup(() => Promise.resolve([]), current);

      await store.getState().open(cited);

      expect(deps.navigate).toHaveBeenCalledWith({
        id: cited.conversationId,
        message: cited.messageId,
        from: null,
      });
    }
  });

  it('supprimée (404) : la retient comme supprimée et n’ouvre rien', async () => {
    const { store, deps } = setup(failing({ kind: 'not_found' }));

    await store.getState().open(cited);

    expect(deps.navigate).not.toHaveBeenCalled();
    expect(store.getState().deleted.has(cited.conversationId)).toBe(true);
    // Le serveur a répondu : il est joignable.
    expect(deps.onFailure).toHaveBeenCalledWith({ kind: 'not_found' });
  });

  it('une discussion déjà sue supprimée ne se vérifie plus', async () => {
    const { store, deps } = setup(failing({ kind: 'not_found' }));
    await store.getState().open(cited);
    deps.api.listMessages.mockClear();

    await store.getState().open(cited);

    expect(deps.api.listMessages).not.toHaveBeenCalled();
  });

  it('code refusé : le signale (les Réglages s’ouvrent) et n’ouvre rien', async () => {
    const { store, deps } = setup(failing({ kind: 'unauthorized' }));

    await store.getState().open(cited);

    expect(deps.onFailure).toHaveBeenCalledWith({ kind: 'unauthorized' });
    expect(deps.navigate).not.toHaveBeenCalled();
    expect(store.getState().deleted.size).toBe(0);
  });

  it.each([
    { kind: 'offline' },
    { kind: 'invalid-response' },
    { kind: 'server', status: 500, code: 'internal', message: 'Erreur interne.' },
  ] satisfies ApiFailure[])(
    'autre échec ($kind) : le signale et l’ouvre quand même, l’écran dit l’erreur',
    async (failure) => {
      const { store, deps } = setup(failing(failure));

      await store.getState().open(cited);

      expect(deps.onFailure).toHaveBeenCalledWith(failure);
      expect(deps.navigate).toHaveBeenCalledWith({
        id: cited.conversationId,
        message: cited.messageId,
        from: CONVERSATION_ID,
      });
      expect(store.getState().deleted.size).toBe(0);
    },
  );

  it('n’ouvre rien si l’écran a changé de discussion pendant la vérification', async () => {
    const answer = deferred<ServerMessage[]>();
    const { store, deps, leaveTo } = setup(() => answer.promise);

    const opening = store.getState().open(cited);
    leaveTo('3c9e5a71-2b4d-4f60-8a1c-5e7d9b0f2a43');
    answer.resolve([]);
    await opening;

    expect(deps.navigate).not.toHaveBeenCalled();
  });

  it('un deuxième toucher pendant la vérification ne la refait pas', async () => {
    const answer = deferred<ServerMessage[]>();
    const { store, deps } = setup(() => answer.promise);

    const first = store.getState().open(cited);
    const second = store.getState().open(cited);
    answer.resolve([]);
    await Promise.all([first, second]);

    expect(deps.api.listMessages).toHaveBeenCalledTimes(1);
    expect(deps.navigate).toHaveBeenCalledTimes(1);
  });
});
