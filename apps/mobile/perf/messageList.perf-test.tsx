import { screen } from '@testing-library/react-native';
import { measureRenders } from 'reassure';

import { fetch as appFetch } from '../src/api/fetch';
import { CONVERSATION_ID, conversation, json, message, serve } from '../test/fakeServer';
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

const COUNT = 500;

/** 250 questions et leurs réponses en Markdown, comme une longue discussion. */
const history = Array.from({ length: COUNT }, (_, index) => {
  const n = String(index / 2 + 1);
  return index % 2 === 0
    ? message('user', `Question ${n} : une idée de recette pour ce soir ?`)
    : message(
        'assistant',
        `Réponse ${String((index + 1) / 2)} : une **soupe de potimarron**.\n\n` +
          '- un potimarron\n- deux oignons\n- un litre de bouillon\n\n' +
          'Compte *quarante minutes* en tout.',
      );
});
const lastText = /^Question 250 /;

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

it(
  'discussion de 500 messages',
  async () => {
    await measureRenders(appAt(`/c/${CONVERSATION_ID}`), {
      beforeEach: () => {
        resetApp();
        fetchMock.mockReset();
        serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
          if (request.method === 'GET' && request.path === '/conversations')
            return json({ conversations: [conversation(CONVERSATION_ID)] });
          if (request.method === 'GET' && request.path.endsWith('/messages'))
            return json({ messages: history });
          throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
        });
      },
      scenario: async () => {
        expect(await screen.findByText(lastText)).toBeOnTheScreen();
      },
    });
  },
  PERF_TIMEOUT_MS,
);
