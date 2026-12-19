import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { pickFromGallery } from '../../src/photos/picker';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import {
  CONVERSATION_ID,
  conversation,
  done,
  fakeStream,
  hang,
  json,
  serve,
  start,
  type FakeStream,
  type Request,
} from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock('../../src/photos/picker', () => ({ takePhoto: jest.fn(), pickFromGallery: jest.fn() }));
jest.mock('../../src/photos/prepare', () => ({
  ...jest.requireActual<object>('../../src/photos/prepare'),
  preparePhoto: (uri: string) =>
    Promise.resolve({ uri: uri.replace('origine', 'reduite'), width: 1600, height: 1200 }),
}));
jest.mock('../../src/photos/files', () => ({
  readPhotoBytes: () => Promise.resolve(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])),
  deletePhotoFile: jest.fn(),
  deletePickedCopy: jest.fn(),
}));

const fetchMock = jest.mocked(appFetch);
const NEW_ID = 'a1b2c3d4-e5f6-4789-8abc-def012345678';
const PHOTO_ID = '5d1f8c2a-3b4e-4f6a-8b7c-9d0e1f2a3b4c';

interface Server {
  requests: Request[];
  streams: FakeStream[];
}

/**
 * The server: one empty conversation, a creation gives `NEW_ID`, each photo gets `PHOTO_ID`, each
 * send opens a stream fed by the test. `override` answers first.
 */
function startServer(
  override?: (request: Request) => Response | Promise<Response> | undefined,
): Server {
  const streams: FakeStream[] = [];
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    const answer = override?.(request);
    if (answer !== undefined) return answer;
    if (request.method === 'GET' && request.path === '/conversations')
      return json({ conversations: [conversation(CONVERSATION_ID)] });
    if (request.method === 'POST' && request.path === '/conversations')
      return json(conversation(NEW_ID, null), 201);
    if (request.method === 'POST' && request.path === '/photos')
      return json({ id: PHOTO_ID, width: 1600, height: 1200 }, 201);
    if (request.method === 'GET' && request.path.endsWith('/messages'))
      return json({ messages: [] });
    if (request.method === 'POST' && request.path.endsWith('/messages')) {
      const stream = fakeStream(request.signal);
      streams.push(stream);
      return stream.response;
    }
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
  return { requests, streams };
}

async function press(label: string): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: label }));
}

/** Adds a photo from the gallery, and waits until it is ready. */
async function addPhoto(): Promise<void> {
  await press('Ajouter une pièce jointe');
  await press('Choisir dans la galerie');
  expect(
    await screen.findByRole('button', { name: 'Photo 1 sur 1, la voir en grand' }),
  ).toBeOnTheScreen();
}

function bodiesOf(server: Server, path: string): unknown[] {
  return server.requests.filter((r) => r.method === 'POST' && r.path === path).map((r) => r.body);
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  useSettingsStore.setState({ settings: undefined });
  fetchMock.mockReset();
  useMessageStore.setState({ conversationId: null, loaded: false });
  useConversationStore.setState({
    conversations: [],
    loaded: false,
    error: null,
    redirect: null,
    connectivity: 'online',
  });
  jest.mocked(pickFromGallery).mockResolvedValue({
    kind: 'picked',
    uris: ['file:///cache/origine-a.jpg'],
  });
});

describe('photos dans une discussion', () => {
  it('une photo sans texte : la bulle la montre avec une roue, puis le message part avec elle', async () => {
    let answerPhoto: (response: Response) => void = () => undefined;
    const server = startServer((request) =>
      request.path === '/photos'
        ? new Promise<Response>((resolve) => {
            answerPhoto = resolve;
          })
        : undefined,
    );
    await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
    await waitFor(() => {
      expect(useMessageStore.getState().loaded).toBe(true);
    });

    await addPhoto();
    await press('Envoyer');

    const bubble = within(await screen.findByTestId('user-message'));
    expect(
      bubble.getByRole('button', { name: 'Photo 1 sur 1, en cours d’envoi, la voir en grand' }),
    ).toBeOnTheScreen();
    expect(bubble.getByTestId('photo-busy')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Arrêter la réponse' })).toBeOnTheScreen();

    await act(async () => {
      answerPhoto(json({ id: PHOTO_ID, width: 1600, height: 1200 }, 201));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    expect(bodiesOf(server, `/conversations/${CONVERSATION_ID}/messages`)).toEqual([
      { content: '', photos: [PHOTO_ID] },
    ]);
    expect(bubble.queryByTestId('photo-busy')).toBeNull();
    server.streams[0]?.push(start, done);
  });

  it('la photo ouverte en grand pendant l’envoi reste ouverte quand la réponse commence', async () => {
    const server = startServer();
    await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
    await waitFor(() => {
      expect(useMessageStore.getState().loaded).toBe(true);
    });
    await addPhoto();
    await press('Envoyer');
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    await fireEvent.press(
      within(screen.getByTestId('user-message')).getByRole('button', {
        name: 'Photo 1 sur 1, la voir en grand',
      }),
    );
    expect(screen.getByTestId('photo-viewer')).toBeOnTheScreen();

    await act(async () => {
      server.streams[0]?.push(start);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        useMessageStore.getState().messages[useMessageStore.getState().keys[0] ?? ''],
      ).not.toHaveProperty('localPhotos');
    });

    expect(screen.getByTestId('photo-viewer')).toBeOnTheScreen();
    server.streams[0]?.push(done);
  });

  it('« Arrêter » pendant l’envoi de la photo : « Non envoyé · Réessayer »', async () => {
    startServer((request) => (request.path === '/photos' ? hang(request) : undefined));
    await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
    await waitFor(() => {
      expect(useMessageStore.getState().loaded).toBe(true);
    });

    await addPhoto();
    await press('Envoyer');
    await press('Arrêter la réponse');

    expect(await screen.findByRole('button', { name: 'Réessayer l’envoi' })).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Photo 1 sur 1, la voir en grand' }),
    ).toBeOnTheScreen();
  });
});

describe('photos dans une nouvelle discussion', () => {
  it('une photo seule crée la discussion, avec une roue, puis envoie la photo et le message', async () => {
    let created: (response: Response) => void = () => undefined;
    const server = startServer((request) => {
      if (request.method === 'GET' && request.path === '/conversations')
        return json({ conversations: [] });
      if (request.method === 'POST' && request.path === '/conversations')
        return new Promise<Response>((resolve) => {
          created = resolve;
        });
      return undefined;
    });
    await renderRouter('./src/app');
    await waitFor(() => {
      expect(useConversationStore.getState().loaded).toBe(true);
    });

    await addPhoto();
    await press('Envoyer');

    const bubble = within(await screen.findByTestId('user-message'));
    expect(bubble.getByTestId('photo-busy')).toBeOnTheScreen();
    await act(async () => {
      created(json(conversation(NEW_ID, null), 201));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    expect(bodiesOf(server, `/conversations/${NEW_ID}/messages`)).toEqual([
      { content: '', photos: [PHOTO_ID] },
    ]);
  });

  it('création en échec : la bulle garde la photo, et « Réessayer » la renvoie', async () => {
    let refuse = true;
    const server = startServer((request) => {
      if (request.method === 'GET' && request.path === '/conversations')
        return json({ conversations: [] });
      if (request.method === 'POST' && request.path === '/conversations' && refuse) {
        refuse = false;
        return Promise.reject(new TypeError('Network request failed'));
      }
      return undefined;
    });
    await renderRouter('./src/app');
    await waitFor(() => {
      expect(useConversationStore.getState().loaded).toBe(true);
    });

    await addPhoto();
    await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'Regarde');
    await press('Envoyer');

    const retry = await screen.findByRole('button', { name: 'Réessayer l’envoi' });
    const bubble = within(screen.getByTestId('user-message'));
    expect(
      bubble.getByRole('button', { name: 'Photo 1 sur 1, la voir en grand' }),
    ).toBeOnTheScreen();
    expect(bubble.getByText('Regarde')).toBeOnTheScreen();

    await fireEvent.press(retry);

    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    expect(bodiesOf(server, `/conversations/${NEW_ID}/messages`)).toEqual([
      { content: 'Regarde', photos: [PHOTO_ID] },
    ]);
  });
});
