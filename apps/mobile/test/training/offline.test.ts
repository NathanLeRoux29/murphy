import { fetch as appFetch } from '../../src/api/fetch';
import { ApiError, failureOf } from '../../src/api/errors';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { isOffline, keptWeek, readTraining } from '../../src/training/offline';
import { weekCopy, weekCopyFile } from '../../src/training/weekCopy';
import { envelope, json, serve } from '../fakeServer';
import { TEST_SETTINGS } from '../secureStore';
import { activeProgram, profile } from '../trainingFixtures';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);

/** The fake server answers every request with `answer`. */
function answerWith(answer: () => Response): void {
  serve(fetchMock, TEST_SETTINGS.serverUrl, answer);
}

function connectivity(): string {
  return useConversationStore.getState().connectivity;
}

async function failureOfRead(): Promise<unknown> {
  try {
    await readTraining((api) => api.getProgram());
  } catch (error) {
    return error;
  }
  throw new Error('la lecture a réussi');
}

beforeEach(() => {
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
  useConversationStore.setState({ connectivity: 'online' });
  const file = weekCopyFile();
  if (file.exists) file.delete();
});

describe('état hors connexion partagé (#463)', () => {
  it('passe hors connexion au premier échec réseau, qui est « hors connexion »', async () => {
    answerWith(() => {
      throw new TypeError('Network request failed');
    });

    const error = await failureOfRead();

    expect(failureOf(error)).toEqual({ kind: 'offline' });
    expect(isOffline(error)).toBe(true);
    expect(connectivity()).toBe('offline');
  });

  it('redevient en ligne à la première réponse', async () => {
    useConversationStore.setState({ connectivity: 'offline' });
    answerWith(() => json(activeProgram));

    await expect(readTraining((api) => api.getProgram())).resolves.toEqual(activeProgram);

    expect(connectivity()).toBe('online');
  });

  it('une réponse d’erreur du serveur n’est pas un échec réseau', async () => {
    useConversationStore.setState({ connectivity: 'offline' });
    answerWith(() => envelope(404, 'not_found', 'Séance introuvable.'));

    const error = await failureOfRead();

    expect(isOffline(error)).toBe(false);
    expect(connectivity()).toBe('online');
  });

  it('une page d’erreur d’un relais (502 sans enveloppe) a répondu : ni hors connexion, ni copie', async () => {
    answerWith(() => new Response('<html>Bad gateway</html>', { status: 502 }));

    const error = await failureOfRead();

    // Le message reste celui de toute l'appli ; seul l'entraînement ne la prend pas pour un réseau coupé.
    expect(failureOf(error)).toEqual({ kind: 'offline' });
    expect(isOffline(error)).toBe(false);
    expect(connectivity()).toBe('online');
  });

  it('une réponse illisible ne prouve rien (une page de connexion du Wi-Fi, par exemple)', async () => {
    useConversationStore.setState({ connectivity: 'offline' });
    answerWith(() => new Response('<html>Connexion</html>', { status: 200 }));

    const error = await failureOfRead();

    expect(error).toBeInstanceOf(ApiError);
    expect(isOffline(error)).toBe(false);
    expect(connectivity()).toBe('offline');
  });
});

describe('semaine gardée, lue sans réseau (#463)', () => {
  it('sans copie, rien', async () => {
    expect(await keptWeek()).toBeNull();
  });

  it('donne la copie, avec le jour et l’heure du téléphone à la place de ceux du serveur', async () => {
    await weekCopy.keepWeek(weekCopy.startRead(), activeProgram, profile);

    // Le 2 janvier à 12:00 à Kiritimati, le fuseau des tests ; le serveur disait le 30 à midi.
    const kept = await keptWeek(new Date('2027-01-01T22:00:00Z'));

    expect(kept).toMatchObject({
      active: { ...activeProgram, today: '2027-01-02', time: '12:00' },
      profile,
    });
    expect(kept?.savedAt).toEqual(expect.any(String));
  });
});
