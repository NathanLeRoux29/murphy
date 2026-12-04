import type { MemoryEvent } from '@murphy/shared';

import { ApiError } from '../../src/api/errors';
import type { MemoryClient } from '../../src/api/memory';
import { createMemoryLineActions, type MemoryLineStore } from '../../src/state/memoryLine';
import { factId, memoryFact } from '../memoryFixtures';

const EVENT_ID = '6a7b8c9d-0e1f-4a2b-8c3d-000000000001';

const undone: MemoryEvent = {
  id: EVENT_ID,
  kind: 'updated',
  factId: factId(1),
  text: 'Habite à Grenoble',
  previous: 'Habite à Annecy',
  undone: true,
};

const CODES = { 400: 'invalid_request', 404: 'not_found', 409: 'conflict' } as const;

/** The error the memory client throws for an error answer of the server. */
function serverError(status: keyof typeof CODES, message: string): ApiError {
  return new ApiError({ kind: 'server', status, code: CODES[status], message });
}

function setup() {
  const memory = {
    listFacts: jest.fn<ReturnType<MemoryClient['listFacts']>, []>(),
    correctFact: jest.fn<ReturnType<MemoryClient['correctFact']>, [string, string]>(),
    deleteFact: jest.fn<ReturnType<MemoryClient['deleteFact']>, [string]>(),
    undoEvent: jest.fn<ReturnType<MemoryClient['undoEvent']>, [string]>(),
  };
  const store: jest.Mocked<MemoryLineStore> = {
    applyMemoryEvents: jest.fn(),
    markMemoryCorrected: jest.fn(),
    markMemoryDeleted: jest.fn(),
  };
  const actions = createMemoryLineActions(memory, () => store);
  return { memory, store, actions };
}

describe('actions de la ligne mémoire', () => {
  describe('lire le fait', () => {
    it('trouve l’état actuel du fait dans la fiche', async () => {
      const { memory, actions } = setup();
      memory.listFacts.mockResolvedValue([memoryFact(0), memoryFact(1, { text: 'Corrigé' })]);

      await expect(actions.findFact(factId(1))).resolves.toEqual({
        status: 'found',
        fact: memoryFact(1, { text: 'Corrigé' }),
      });
    });

    it('dit quand le fait n’est plus sur la fiche', async () => {
      const { memory, actions } = setup();
      memory.listFacts.mockResolvedValue([memoryFact(0)]);

      await expect(actions.findFact(factId(1))).resolves.toEqual({ status: 'absent' });
    });

    it('donne le message d’une lecture qui échoue', async () => {
      const { memory, actions } = setup();
      memory.listFacts.mockRejectedValue(new ApiError({ kind: 'offline' }));

      await expect(actions.findFact(factId(1))).resolves.toEqual({
        status: 'failed',
        message: 'Murphy fait dodo : impossible de joindre le serveur.',
      });
    });
  });

  describe('corriger', () => {
    it('corrige le fait, puis la ligne en garde la trace', async () => {
      const { memory, store, actions } = setup();
      memory.correctFact.mockResolvedValue(
        memoryFact(1, { text: 'Habite à Lyon', origin: 'said' }),
      );

      await expect(actions.correct(EVENT_ID, factId(1), 'Habite à Lyon')).resolves.toEqual({
        ok: true,
      });

      expect(memory.correctFact).toHaveBeenCalledWith(factId(1), 'Habite à Lyon');
      expect(store.markMemoryCorrected).toHaveBeenCalledWith(EVENT_ID, {
        text: 'Habite à Lyon',
        origin: 'said',
      });
    });

    it('un échec laisse la ligne telle quelle, avec le message du serveur', async () => {
      const { memory, store, actions } = setup();
      memory.correctFact.mockRejectedValue(
        serverError(
          400,
          'Ce fait ressemble à un mot de passe, un code, un numéro de carte ou une clé : il n’est pas enregistré.',
        ),
      );

      await expect(actions.correct(EVENT_ID, factId(1), 'x')).resolves.toEqual({
        ok: false,
        message:
          'Ce fait ressemble à un mot de passe, un code, un numéro de carte ou une clé : il n’est pas enregistré.',
      });
      expect(store.markMemoryCorrected).not.toHaveBeenCalled();
    });

    it('un fait parti entre-temps : un message clair', async () => {
      const { memory, actions } = setup();
      memory.correctFact.mockRejectedValue(serverError(404, 'Fait introuvable.'));

      await expect(actions.correct(EVENT_ID, factId(1), 'x')).resolves.toEqual({
        ok: false,
        message: 'Ce fait n’est plus dans ta mémoire.',
      });
    });
  });

  describe('supprimer', () => {
    it('supprime le fait, puis ses lignes en gardent la trace', async () => {
      const { memory, store, actions } = setup();
      memory.deleteFact.mockResolvedValue(undefined);

      await expect(actions.remove(factId(1), 'Habite à Lyon')).resolves.toEqual({ ok: true });

      expect(memory.deleteFact).toHaveBeenCalledWith(factId(1));
      expect(store.markMemoryDeleted).toHaveBeenCalledWith(factId(1), 'Habite à Lyon');
    });

    it('un fait parti entre-temps : un message clair, rien ne change', async () => {
      const { memory, store, actions } = setup();
      memory.deleteFact.mockRejectedValue(serverError(404, 'Fait introuvable.'));

      await expect(actions.remove(factId(1), 'Habite à Lyon')).resolves.toEqual({
        ok: false,
        message: 'Ce fait n’est plus dans ta mémoire.',
      });
      expect(store.markMemoryDeleted).not.toHaveBeenCalled();
    });
  });

  describe('annuler', () => {
    it('annule, puis montre les événements annulés', async () => {
      const { memory, store, actions } = setup();
      memory.undoEvent.mockResolvedValue([undone]);

      await expect(actions.undo(EVENT_ID)).resolves.toEqual({ ok: true });

      expect(memory.undoEvent).toHaveBeenCalledWith(EVENT_ID);
      expect(store.applyMemoryEvents).toHaveBeenCalledWith([undone]);
    });

    it('un fait changé depuis (409) : le message du serveur, clair', async () => {
      const { memory, store, actions } = setup();
      memory.undoEvent.mockRejectedValue(
        serverError(409, 'Ce fait a changé depuis : l’annulation n’est plus possible.'),
      );

      await expect(actions.undo(EVENT_ID)).resolves.toEqual({
        ok: false,
        message: 'Ce fait a changé depuis : l’annulation n’est plus possible.',
      });
      expect(store.applyMemoryEvents).not.toHaveBeenCalled();
    });

    it('un fait supprimé depuis (404) : plus rien à annuler, dit clairement', async () => {
      const { memory, actions } = setup();
      memory.undoEvent.mockRejectedValue(serverError(404, 'Événement introuvable.'));

      await expect(actions.undo(EVENT_ID)).resolves.toEqual({
        ok: false,
        message: 'Ce fait n’est plus dans ta mémoire : il n’y a plus rien à annuler.',
      });
    });

    it('le serveur injoignable : son message', async () => {
      const { memory, actions } = setup();
      memory.undoEvent.mockRejectedValue(new TypeError('Network request failed'));

      await expect(actions.undo(EVENT_ID)).resolves.toEqual({
        ok: false,
        message: 'Murphy fait dodo : impossible de joindre le serveur.',
      });
    });
  });
});
