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

/**
 * Sous Jest, FlashList n'a aucune mise en page et rend les 500 cellules d'un coup : elle le signale
 * à chaque passage, avec une pile de 200 lignes. C'est attendu ici (la mesure porte sur un rendu
 * non virtualisé) : ce seul avertissement est tu, les autres restent affichés.
 */
const FLASH_LIST_WARNING = 'Exceeded max renders without commit';

beforeAll(() => {
  const warn = console.warn.bind(console);
  jest.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith(FLASH_LIST_WARNING)) return;
    warn(...args);
  });
});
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
