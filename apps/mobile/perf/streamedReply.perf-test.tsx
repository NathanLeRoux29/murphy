import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { measureRenders } from 'reassure';

import { fetch as appFetch } from '../src/api/fetch';
import { useMessageStore } from '../src/state/messages';
import {
  CONVERSATION_ID,
  conversation,
  delta,
  done,
  fakeStream,
  json,
  message,
  serve,
  start,
  type FakeStream,
} from '../test/fakeServer';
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

const DELTAS = 200;
/**
 * L'écart entre deux `delta`, sur l'horloge simulée : un modèle qui écrit vite. L'appli regroupe ce
 * qui arrive avant de l'afficher (DELTA_FLUSH_MS) : c'est ce regroupement que la mesure surveille.
 */
const DELTA_GAP_MS = 20;

const history = [
  message('user', 'Une recette de crêpes ?'),
  message('assistant', 'Il faut de la **farine** et des œufs.'),
];

/** Le flux de la réponse en cours, ouvert par l'envoi du message. */
let stream: FakeStream | undefined;

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

it(
  'réponse reçue en 200 delta à la suite',
  async () => {
    await measureRenders(appAt(`/c/${CONVERSATION_ID}`), {
      beforeEach: () => {
        resetApp();
        stream = undefined;
        fetchMock.mockReset();
        serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
          if (request.method === 'GET' && request.path === '/conversations')
            return json({ conversations: [conversation(CONVERSATION_ID)] });
          if (request.method === 'GET' && request.path.endsWith('/messages'))
            return json({ messages: history });
          if (request.method === 'POST' && request.path.endsWith('/messages')) {
            stream = fakeStream(request.signal);
            return stream.response;
          }
          throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
        });
      },
      scenario: async () => {
        expect(await screen.findByText('Une recette de crêpes ?')).toBeOnTheScreen();
        await fireEvent.changeText(
          screen.getByLabelText('Message pour Murphy'),
          'Et des gaufres ?',
        );
        await fireEvent.press(screen.getByRole('button', { name: 'Envoyer' }));
        const reply = await waitFor(() => {
          if (stream === undefined) throw new Error('Flux absent');
          return stream;
        });

        reply.push(start);
        for (let n = 1; n <= DELTAS; n += 1) {
          reply.push(delta(`mot${String(n)} `));
          await act(() => jest.advanceTimersByTimeAsync(DELTA_GAP_MS));
        }
        reply.push(done);
        reply.close();

        expect(await screen.findByText(/\bmot200\s*$/)).toBeOnTheScreen();
        await waitFor(() => {
          expect(useMessageStore.getState().replying).toBe(false);
        });
      },
    });
  },
  PERF_TIMEOUT_MS,
);
