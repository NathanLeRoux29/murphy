import { ApiError } from '../../src/api/errors';
import { useConversationStore } from '../../src/state/conversations';
import { keptWeek, reported } from '../../src/training/offline';
import { weekCopy, weekCopyFile } from '../../src/training/weekCopy';
import { activeProgram, profile } from '../trainingFixtures';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);

function connectivity(): string {
  return useConversationStore.getState().connectivity;
}

beforeEach(() => {
  useConversationStore.setState({ connectivity: 'online' });
  const file = weekCopyFile();
  if (file.exists) file.delete();
});

describe('état hors connexion partagé (#463)', () => {
  it('passe hors connexion au premier échec réseau, et le transmet', async () => {
    const failure = new ApiError({ kind: 'offline' });

    await expect(reported(Promise.reject(failure))).rejects.toBe(failure);

    expect(connectivity()).toBe('offline');
  });

  it('redevient en ligne à la première réponse', async () => {
    useConversationStore.setState({ connectivity: 'offline' });

    await expect(reported(Promise.resolve(3))).resolves.toBe(3);

    expect(connectivity()).toBe('online');
  });

  it('une réponse d’erreur du serveur n’est pas un échec réseau', async () => {
    useConversationStore.setState({ connectivity: 'offline' });
    const refusal = new ApiError({
      kind: 'server',
      status: 404,
      code: 'not_found',
      message: 'Séance introuvable.',
    });

    await expect(reported(Promise.reject(refusal))).rejects.toBe(refusal);

    expect(connectivity()).toBe('online');
  });

  it('une réponse illisible ne prouve rien (une page de connexion du Wi-Fi, par exemple)', async () => {
    useConversationStore.setState({ connectivity: 'offline' });

    await expect(
      reported(Promise.reject(new ApiError({ kind: 'invalid-response' }))),
    ).rejects.toBeInstanceOf(ApiError);

    expect(connectivity()).toBe('offline');
  });
});

describe('semaine gardée, lue sans réseau (#463)', () => {
  it('sans copie, rien', async () => {
    expect(await keptWeek()).toBeNull();
  });

  it('donne la copie, avec le jour et l’heure du téléphone à la place de ceux du serveur', async () => {
    await weekCopy.keepWeek(activeProgram, profile);

    // Le 2 janvier à 12:00 à Kiritimati, le fuseau des tests ; le serveur disait le 30 à midi.
    const kept = await keptWeek(new Date('2027-01-01T22:00:00Z'));

    expect(kept).toMatchObject({
      active: { ...activeProgram, today: '2027-01-02', time: '12:00' },
      profile,
    });
    expect(kept?.savedAt).toEqual(expect.any(String));
  });
});
