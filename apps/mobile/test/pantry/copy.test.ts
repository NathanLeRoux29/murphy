import { File, Paths } from 'expo-file-system';

import { fetch as appFetch } from '../../src/api/fetch';
import { failureOf } from '../../src/api/errors';
import { createPantryCopy } from '../../src/pantry/copy';
import { readPantry } from '../../src/pantry/offline';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { isOffline } from '../../src/training/offline';
import { json, serve } from '../fakeServer';
import { pantryItem } from '../pantryFixtures';
import { TEST_SETTINGS } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);

/** Wednesday 30 December 2026, 05:02 UTC: when the copy is kept. */
const SAVED = new Date('2026-12-30T05:02:00.000Z');

const SERVER = 'http://murphy.test:3000';

const ITEMS = [
  pantryItem(1, 'Courgettes', { quantity: 2, expiresOn: '2026-12-31' }),
  pantryItem(2, 'Riz basmati', { quantity: 1, unit: 'kg', place: 'pantry' }),
];

function testFile(): File {
  return new File(Paths.document, 'test-pantry.json');
}

function copyAt(server: string | null = SERVER) {
  return createPantryCopy({ file: testFile, server: () => server, now: () => SAVED });
}

beforeEach(() => {
  for (const file of [testFile(), new File(`${testFile().uri}.tmp`)]) {
    if (file.exists) file.delete();
  }
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
  useConversationStore.setState({ connectivity: 'online' });
});

describe('copie du placard (#619)', () => {
  it('sans fichier, il n’y a pas de copie', async () => {
    expect(await copyAt().read()).toBeNull();
  });

  it('garde les produits avec l’heure de la copie, et les relit', async () => {
    const copy = copyAt();

    await copy.keep(copy.startRead(), ITEMS);

    expect(await copyAt().read()).toEqual({ savedAt: SAVED.toISOString(), value: ITEMS });
  });

  it('ne lit pas la copie d’un autre serveur', async () => {
    const copy = copyAt();
    await copy.keep(copy.startRead(), ITEMS);

    expect(await copyAt('http://autre.test:3000').read()).toBeNull();
  });

  it('ne lit pas un fichier abîmé', async () => {
    await testFile().write(
      JSON.stringify({ version: 1, server: SERVER, savedAt: SAVED.toISOString(), items: [{}] }),
    );

    expect(await copyAt().read()).toBeNull();
  });
});

describe('lecture du placard et état hors connexion (#619)', () => {
  it('passe hors connexion quand le serveur ne répond pas', async () => {
    serve(fetchMock, TEST_SETTINGS.serverUrl, () => {
      throw new TypeError('Network request failed');
    });

    const error: unknown = await readPantry((api) => api.list()).catch((reason: unknown) => reason);

    expect(failureOf(error)).toEqual({ kind: 'offline' });
    expect(isOffline(error)).toBe(true);
    expect(useConversationStore.getState().connectivity).toBe('offline');
  });

  it('redevient en ligne à la réponse', async () => {
    useConversationStore.setState({ connectivity: 'offline' });
    serve(fetchMock, TEST_SETTINGS.serverUrl, () => json({ items: ITEMS }));

    await expect(readPantry((api) => api.list())).resolves.toEqual(ITEMS);
    expect(useConversationStore.getState().connectivity).toBe('online');
  });
});
