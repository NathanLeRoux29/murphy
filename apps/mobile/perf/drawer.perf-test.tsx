import { fireEvent, screen, within } from '@testing-library/react-native';
import { measureRenders } from 'reassure';

import { fetch as appFetch } from '../src/api/fetch';
import { CONVERSATION_ID, conversation, json, serve } from '../test/fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../test/preloadRoutes';
import { TEST_SETTINGS } from '../test/secureStore';
import { PERF_TIMEOUT_MS, appAt, resetApp } from './app';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () =>
    jest.requireActual<typeof import('../test/secureStore')>('../test/secureStore')
      .nativeSecureStoreMock,
);
jest.mock('../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);

const COUNT = 300;
const HOUR_MS = 3_600_000;

/**
 * 300 conversations, une par heure en remontant à partir de la première : elles se répartissent
 * entre « Aujourd'hui », « Hier » et les plus anciennes. Des dates fixes : les groupes dépendent de
 * l'horloge simulée, la même à chaque passage.
 */
const conversations = Array.from({ length: COUNT }, (_, index) => {
  const updatedAt = new Date(Date.parse('2026-11-29T10:00:00.000Z') - index * HOUR_MS);
  const id = `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
  return {
    ...conversation(index === 0 ? CONVERSATION_ID : id, `Discussion ${String(index + 1)}`),
    updatedAt: updatedAt.toISOString(),
  };
});

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

it(
  'menu des discussions avec 300 conversations',
  async () => {
    await measureRenders(appAt(`/c/${CONVERSATION_ID}`), {
      beforeEach: () => {
        resetApp();
        jest.setSystemTime(new Date('2026-11-29T12:00:00.000Z'));
        fetchMock.mockReset();
        serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
          if (request.method === 'GET' && request.path === '/conversations')
            return json({ conversations });
          if (request.method === 'GET' && request.path.endsWith('/messages'))
            return json({ messages: [] });
          throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
        });
      },
      scenario: async () => {
        await fireEvent.press(await screen.findByRole('button', { name: 'Ouvrir le menu' }));
        const menu = await screen.findByTestId('drawer-content');
        expect(
          await within(menu).findByRole('button', { name: `Discussion ${String(COUNT)}` }),
        ).toBeOnTheScreen();
      },
    });
  },
  PERF_TIMEOUT_MS,
);
