import type { Timer, VoiceStatusResponse } from '@murphy/shared';
import { Directory, Paths } from 'expo-file-system';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { AccessibilityInfo, AppState, type AppStateStatus } from 'react-native';

import { voiceApi } from '../../src/api';
import { fetch as appFetch } from '../../src/api/fetch';
import { COOKING_NOT_UNDERSTOOD } from '../../src/format/cooking';
import * as remindersApp from '../../src/reminders/app';
import { useSettingsStore } from '../../src/settings/store';
import { chatOutbox, NEW_DISCUSSIONS } from '../../src/state/chatOutbox';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { useVoiceStore } from '../../src/state/voice';
import { MICROPHONE_CUT } from '../../src/voice/cookingVoice';
import { readRecording } from '../../src/voice/files';
import { SILENCE_END_MS } from '../../src/voice/silence';
import { ECHO_GUARD_MS, useSpeechStore } from '../../src/voice/speech';
import { audioFake, lastRecorder, resetExpoAudio, type FakePlayer } from '../expoAudioStandIn';
import { conversation, fakeStream, hang, json, serve, type Request } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { recipe, recipesHandler, recipesState, type RecipesState } from '../recipesFixtures';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock('../../src/voice/chime', () => ({
  playMicChime: jest.fn(() => Promise.resolve()),
}));
jest.mock('../../src/voice/files', () => ({
  readRecording: jest.fn(),
  deleteRecording: jest.fn(),
}));

/** How many screens currently keep the phone awake. */
let keptAwake = 0;
jest.mock('expo-keep-awake', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useKeepAwake: () => {
      useEffect(() => {
        keptAwake += 1;
        return () => {
          keptAwake -= 1;
        };
      }, []);
    },
  };
});

const fetchMock = jest.mocked(appFetch);
const CURRY = recipe(1);
const TIMER_ID = '33333333-3333-4333-8333-333333333333';
const NEW_CONVERSATION = 'a1b2c3d4-e5f6-4789-8abc-def012345678';
/** The progress bar is hidden from the screen reader, which the queries skip by default. */
const HIDDEN = { includeHiddenElements: true };

const READY: VoiceStatusResponse = {
  transcription: { ready: true, model: 'whisper-small' },
  speech: { ready: true, model: 'qwen3-tts', voices: ['serena'], voice: 'serena' },
};

interface Kitchen {
  recipes: RecipesState;
  timers: Timer[];
}

function kitchen(timers: Timer[] = []): Kitchen {
  return { recipes: recipesState([CURRY]), timers };
}

/** The notebook, the timers and the start of a discussion, as the server answers them. */
function startServer(state: Kitchen): Request[] {
  const recipes = recipesHandler(state.recipes, (request) => {
    if (request.path === `/recipes/${CURRY.id}/cooked` && request.method === 'POST') {
      const index = state.recipes.recipes.findIndex((one) => one.id === CURRY.id);
      const cooked = { ...CURRY, cookedAt: '2026-12-29T19:00:00.000Z' };
      state.recipes.recipes[index] = cooked;
      return json(cooked);
    }
    return undefined;
  });
  return serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    if (request.path === '/voice') return hang(request);
    if (request.path === '/timers' && request.method === 'GET') {
      return json({ timers: state.timers });
    }
    if (request.path === '/timers' && request.method === 'POST') {
      const body = request.body as { label: string; durationMs: number };
      const created: Timer = {
        id: TIMER_ID,
        label: body.label,
        endsAt: new Date(Date.now() + body.durationMs).toISOString(),
        status: 'running',
      };
      state.timers.push(created);
      return json(created, 201);
    }
    if (request.path === '/conversations' && request.method === 'POST') {
      return json(conversation(NEW_CONVERSATION, null), 201);
    }
    if (request.path.endsWith('/messages') && request.method === 'POST') {
      return fakeStream(request.signal).response;
    }
    if (request.path.endsWith('/messages')) return json({ messages: [] });
    if (request.path === '/conversations') return json({ conversations: [] });
    return recipes(request);
  });
}

async function openCook(state: Kitchen = kitchen(), servings = '2'): Promise<Request[]> {
  const requests = startServer(state);
  await renderRouter('./src/app', {
    initialUrl: `/recipes/${CURRY.id}/cook?servings=${servings}`,
  });
  await screen.findByTestId('cook-step');
  return requests;
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

function writes(requests: Request[]): { method: string; path: string; body: unknown }[] {
  return requests
    .filter((request) => request.method !== 'GET')
    .map(({ method, path, body }) => ({ method, path, body }));
}

/** A horizontal swipe of `dx` px on the step, replayed through the mapped responder handlers. */
async function swipe(dx: number): Promise<void> {
  const node = screen.getByTestId('cook-step');
  const history = (previousPageX: number, currentPageX: number, stamp: number) => ({
    touchBank: [
      {
        touchActive: true,
        identifier: 1,
        startTimeStamp: 0,
        currentTimeStamp: stamp,
        previousPageX,
        currentPageX,
        previousPageY: 0,
        currentPageY: 0,
      },
    ],
    numberActiveTouches: 1,
    indexOfSingleActiveTouch: 0,
    mostRecentTimeStamp: stamp,
  });
  await act(() => {
    (node.props['onResponderGrant'] as (event: unknown) => void)({
      touchHistory: history(200, 200, 10),
    });
    (node.props['onResponderMove'] as (event: unknown) => void)({
      touchHistory: history(200, 200 + dx, 20),
    });
    (node.props['onResponderRelease'] as (event: unknown) => void)({});
  });
}

const appStateListeners = new Set<(state: AppStateStatus) => void>();

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  resetExpoAudio();
  keptAwake = 0;
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  useVoiceStore.setState({ status: null });
  useSpeechStore.getState().stop();
  useMessageStore.setState({ conversationId: null, loaded: false });
  useConversationStore.setState({ connectivity: 'online' });
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  jest.spyOn(remindersApp, 'syncAppReminders').mockResolvedValue();
  jest.mocked(readRecording).mockResolvedValue(new Uint8Array([1]));
  appStateListeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListeners.add(listener);
    return {
      remove: () => {
        appStateListeners.delete(listener);
      },
    };
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  useVoiceStore.setState({ status: null });
});

describe('mode cuisine (#588)', () => {
  it('montre une étape par écran, aux parts choisies sur la recette, et garde l’écran allumé', async () => {
    await openCook();

    expect(screen.getByText('Curry de poulet au lait de coco · 2 parts')).toBeOnTheScreen();
    expect(screen.getByText('Étape 1 sur 3')).toBeOnTheScreen();
    // Le lecteur d'écran dit l'étape une fois : par le texte, pas aussi par la barre.
    expect(screen.queryByLabelText('Étape 1 sur 3')).toBeNull();
    expect(screen.getByText('Émincer l’oignon et couper le poulet en morceaux.')).toBeOnTheScreen();
    expect(screen.getAllByTestId('cook-progress-on', HIDDEN)).toHaveLength(1);
    expect(screen.getAllByTestId('cook-progress-off', HIDDEN)).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Précédent' })).toBeDisabled();
    expect(keptAwake).toBe(1);
  });

  it('prend les parts de la recette sans paramètre lisible', async () => {
    await openCook(kitchen(), 'beaucoup');

    expect(screen.getByText('Curry de poulet au lait de coco · 4 parts')).toBeOnTheScreen();
  });

  it('passe d’une étape à l’autre par « Suivant » et « Précédent », la progression suit', async () => {
    await openCook();

    await press('Suivant');
    expect(screen.getByText('Étape 2 sur 3')).toBeOnTheScreen();
    expect(screen.getAllByTestId('cook-progress-on', HIDDEN)).toHaveLength(2);

    await press('Précédent');
    expect(screen.getByText('Étape 1 sur 3')).toBeOnTheScreen();
  });

  it('change d’étape d’un glissement à gauche ou à droite', async () => {
    await openCook();

    await swipe(-120);
    expect(await screen.findByText('Étape 2 sur 3')).toBeOnTheScreen();
    await swipe(120);
    expect(await screen.findByText('Étape 1 sur 3')).toBeOnTheScreen();
    // Un glissement trop court ne change rien, ni avant la première étape.
    await swipe(-20);
    await swipe(120);
    expect(screen.getByText('Étape 1 sur 3')).toBeOnTheScreen();
  });

  it('montre « Pour cette étape » : les ingrédients nommés, aux parts choisies', async () => {
    await openCook();
    await press('Suivant');
    await press('Suivant');

    expect(screen.getByText('Pour cette étape')).toBeOnTheScreen();
    expect(screen.getByText('20 cl de lait de coco')).toBeOnTheScreen();
  });

  it('lance le minuteur de l’étape, en montre le compte à rebours, et l’arrête', async () => {
    const stop = jest.spyOn(remindersApp, 'stopTimer').mockResolvedValue('sent');
    const requests = await openCook();
    // L'étape 1 n'a pas de durée : pas de minuteur.
    expect(screen.queryByRole('button', { name: /^Lancer/u })).toBeNull();
    await press('Suivant');

    await press('Lancer 5 min');

    expect(await screen.findByTestId('cook-timer')).toBeOnTheScreen();
    expect(writes(requests)).toEqual([
      {
        method: 'POST',
        path: '/timers',
        body: {
          label: 'Curry de poulet au lait de coco · Faire revenir l’oignon 5…',
          durationMs: 300_000,
        },
      },
    ]);
    expect(screen.getByTestId('cook-timer-countdown')).toHaveTextContent(/^0[45]:\d\d$/u);
    expect(screen.getByText('Faire revenir l’oignon 5…')).toBeOnTheScreen();
    // Le téléphone programme sa sonnerie.
    expect(remindersApp.syncAppReminders).toHaveBeenCalled();

    await press('Arrêter le minuteur Faire revenir l’oignon 5…');

    expect(stop).toHaveBeenCalledWith(TIMER_ID);
    await waitFor(() => {
      expect(screen.queryByTestId('cook-timer')).toBeNull();
    });
  });

  it('retrouve les minuteurs de la recette encore en marche', async () => {
    const running: Timer = {
      id: TIMER_ID,
      label: 'Curry de poulet au lait de coco · Laisser mijoter',
      endsAt: new Date(Date.now() + 600_000).toISOString(),
      status: 'running',
    };
    const other: Timer = { ...running, id: '44444444-4444-4444-8444-444444444444', label: 'Pâtes' };
    await openCook(kitchen([running, other]));

    expect(await screen.findByText('Laisser mijoter')).toBeOnTheScreen();
    expect(screen.queryByText('Pâtes')).toBeNull();
  });

  it('dit un minuteur que le serveur refuse', async () => {
    startServer(kitchen());
    const handle = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) => {
      if (typeof input === 'string' && input.endsWith('/timers') && init?.method === 'POST') {
        return json({ error: { code: 'invalid_request', message: 'Minuteur invalide.' } }, 400);
      }
      return handle === undefined ? json({}) : handle(input, init);
    });
    await renderRouter('./src/app', { initialUrl: `/recipes/${CURRY.id}/cook?servings=2` });
    await screen.findByTestId('cook-step');
    await press('Suivant');

    await press('Lancer 5 min');

    expect(await screen.findByText('Minuteur invalide.')).toBeOnTheScreen();
    expect(screen.queryByTestId('cook-timer')).toBeNull();
  });

  it('« Terminé » note la recette cuisinée, ferme le mode et propose de la noter', async () => {
    const state = kitchen();
    const requests = startServer(state);
    await renderRouter('./src/app', { initialUrl: `/recipes/${CURRY.id}` });
    await screen.findByTestId('recipe-content');
    await press('Une part de moins');
    await press('Cuisiner');
    await screen.findByTestId('cook-step');
    expect(screen.getByText('Curry de poulet au lait de coco · 3 parts')).toBeOnTheScreen();
    await press('Suivant');
    await press('Suivant');
    expect(screen.queryByRole('button', { name: 'Suivant' })).toBeNull();

    await press('Terminé');

    expect(await screen.findByTestId('recipe-rate-sheet')).toBeOnTheScreen();
    expect(screen.queryByTestId('cook-step')).toBeNull();
    expect(keptAwake).toBe(0);
    await press('4 étoiles sur 5');
    await waitFor(() => {
      expect(screen.queryByTestId('recipe-rate-sheet')).toBeNull();
    });
    expect(writes(requests)).toEqual([
      { method: 'POST', path: `/recipes/${CURRY.id}/cooked`, body: undefined },
      { method: 'PUT', path: `/recipes/${CURRY.id}`, body: { rating: 4 } },
    ]);
  });

  it('« Plus tard » referme la proposition sans rien noter', async () => {
    const requests = startServer(kitchen());
    await renderRouter('./src/app', { initialUrl: `/recipes/${CURRY.id}` });
    await screen.findByTestId('recipe-content');
    await press('Cuisiner');
    await screen.findByTestId('cook-step');
    await press('Suivant');
    await press('Suivant');
    await press('Terminé');
    await screen.findByTestId('recipe-rate-sheet');

    await press('Plus tard');

    await waitFor(() => {
      expect(screen.queryByTestId('recipe-rate-sheet')).toBeNull();
    });
    expect(writes(requests).map((one) => one.method)).toEqual(['POST']);
  });

  it('dit l’échec de « Terminé » et reste sur l’étape', async () => {
    const state = kitchen();
    startServer(state);
    const handle = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) => {
      if (typeof input === 'string' && input.endsWith('/cooked')) {
        return json({ error: { code: 'not_found', message: 'Recette introuvable.' } }, 404);
      }
      return handle === undefined ? json({}) : handle(input, init);
    });
    await renderRouter('./src/app', { initialUrl: `/recipes/${CURRY.id}/cook` });
    await screen.findByTestId('cook-step');
    await press('Suivant');
    await press('Suivant');

    await press('Terminé');

    expect(await screen.findByText('Recette introuvable.')).toBeOnTheScreen();
    expect(screen.getByTestId('cook-step')).toBeOnTheScreen();
  });

  it('la croix ferme le mode cuisine', async () => {
    startServer(kitchen());
    await renderRouter('./src/app', { initialUrl: `/recipes/${CURRY.id}` });
    await screen.findByTestId('recipe-content');
    await press('Cuisiner');
    await screen.findByTestId('cook-step');

    await press('Fermer le mode cuisine');

    expect(await screen.findByTestId('recipe-content')).toBeOnTheScreen();
    expect(screen.queryByTestId('recipe-rate-sheet')).toBeNull();
  });

  it('dit une recette introuvable', async () => {
    startServer({ recipes: recipesState([]), timers: [] });
    await renderRouter('./src/app', { initialUrl: `/recipes/${CURRY.id}/cook` });

    expect(await screen.findByText('Recette introuvable.')).toBeOnTheScreen();
  });

  it('dit une adresse qui ne nomme pas de recette', async () => {
    startServer(kitchen());
    await renderRouter('./src/app', { initialUrl: '/recipes/pas-une-recette/cook' });

    expect(await screen.findByText('Recette introuvable.')).toBeOnTheScreen();
  });

  it('sans voix prête, pas de haut-parleur', async () => {
    await openCook();

    expect(screen.queryByRole('button', { name: 'Lire à voix haute' })).toBeNull();
  });
});

describe('mode cuisine à voix haute (#588)', () => {
  let transcribe: jest.SpyInstance;

  async function voiceReady(status: VoiceStatusResponse = READY): Promise<void> {
    await act(async () => {
      useVoiceStore.setState({ status });
      await Promise.resolve();
    });
  }

  function lastPlayer(): FakePlayer {
    const found = audioFake.players.at(-1);
    if (found === undefined) throw new Error('Aucun lecteur.');
    return found;
  }

  function spokenBy(found: FakePlayer): string | null {
    const { uri } = found.source as { uri: string };
    return new URL(uri).searchParams.get('text');
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      jest.advanceTimersByTime(ms);
      await Promise.resolve();
    });
  }

  /** Murphy reads what he has to say to its end, and the echo of his voice dies away. */
  async function readOut(): Promise<void> {
    await act(() => {
      lastPlayer().start();
      lastPlayer().finish();
    });
    await advance(ECHO_GUARD_MS);
    await advance(0);
  }

  /** The owner says `text`, as the recognition hears it. */
  async function talk(text: string): Promise<void> {
    transcribe.mockResolvedValueOnce(text);
    lastRecorder().metering = -10;
    await advance(1_000);
    lastRecorder().metering = -160;
    await advance(SILENCE_END_MS + 200);
    await advance(0);
    await advance(0);
  }

  beforeEach(() => {
    transcribe = jest.spyOn(voiceApi, 'transcribe');
    audioFake.granted = true;
  });

  async function openAloud(): Promise<Request[]> {
    const requests = await openCook();
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    await voiceReady();
    await press('Lire à voix haute');
    await advance(0);
    return requests;
  }

  it('lit l’étape, puis écoute', async () => {
    await openAloud();

    expect(spokenBy(lastPlayer())).toBe(
      'Étape 1 sur 3. Émincer l’oignon et couper le poulet en morceaux.',
    );
    expect(screen.getByRole('button', { name: 'Arrêter la voix' })).toBeOnTheScreen();

    await readOut();

    expect(lastRecorder().isRecording).toBe(true);
    expect(screen.getByText(/J’écoute…/u)).toBeOnTheScreen();
  });

  it('passe à l’étape suivante sur « suivant », et la lit', async () => {
    await openAloud();
    await readOut();

    await talk('Suivant.');

    expect(screen.getByText('Étape 2 sur 3')).toBeOnTheScreen();
    expect(spokenBy(lastPlayer())).toBe(
      'Étape 2 sur 3. Faire revenir l’oignon 5 min dans un peu d’huile.',
    );
  });

  it('lit l’étape où l’on va d’un toucher', async () => {
    await openAloud();
    await readOut();

    await press('Suivant');
    await advance(0);

    expect(spokenBy(lastPlayer())).toBe(
      'Étape 2 sur 3. Faire revenir l’oignon 5 min dans un peu d’huile.',
    );
  });

  it('répond à « combien de … » aux parts choisies, sans Murphy', async () => {
    const requests = await openAloud();
    await readOut();

    await talk('Combien de lait de coco ?');

    expect(screen.getByText('« Combien de lait de coco ? »')).toBeOnTheScreen();
    expect(screen.getByText('20 centilitres de lait de coco.')).toBeOnTheScreen();
    expect(spokenBy(lastPlayer())).toBe('20 centilitres de lait de coco.');
    expect(requests.some((request) => request.path.includes('/messages'))).toBe(false);
  });

  it('lance le minuteur de l’étape à la voix', async () => {
    const requests = await openAloud();
    await press('Suivant');
    await advance(0);
    await readOut();

    await talk('Lance le minuteur.');
    await advance(0);

    expect(writes(requests)).toEqual([
      expect.objectContaining({ method: 'POST', path: '/timers' }),
    ]);
    expect(spokenBy(lastPlayer())).toBe('Minuteur de 5 min lancé.');
  });

  it('ne comprend pas une question : propose de la demander à Murphy, la recette en contexte', async () => {
    const requests = await openAloud();
    await readOut();

    await talk('Par quoi remplacer la crème ?');

    expect(spokenBy(lastPlayer())).toBe(COOKING_NOT_UNDERSTOOD);
    jest.useRealTimers();
    await press('Demander à Murphy : « Par quoi remplacer la crème ? »');

    await waitFor(() => {
      expect(
        requests.some((request) => request.path === `/conversations/${NEW_CONVERSATION}/messages`),
      ).toBe(true);
    });
    const sent = requests.find(
      (request) => request.path === `/conversations/${NEW_CONVERSATION}/messages`,
    );
    expect(sent?.body).toMatchObject({
      content:
        'À propos de la recette « Curry de poulet au lait de coco » : Par quoi remplacer la crème ?',
    });
  });

  it('sans réseau, « Demander à Murphy » garde la demande et le dit', async () => {
    const create = jest.spyOn(useConversationStore.getState(), 'create');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');
    const folder = new Directory(Paths.document, 'chat-waiting');
    if (folder.exists) folder.delete();
    await openAloud();
    await readOut();
    await talk('Par quoi remplacer la crème ?');
    jest.useRealTimers();
    useConversationStore.setState({ connectivity: 'offline' });

    await press('Demander à Murphy : « Par quoi remplacer la crème ? »');

    await waitFor(() => {
      expect(announce).toHaveBeenCalledWith('Ta demande partira au retour du réseau.', {
        queue: true,
      });
    });
    expect(create).not.toHaveBeenCalled();
    await expect(chatOutbox.list(NEW_DISCUSSIONS)).resolves.toMatchObject([
      {
        text: 'À propos de la recette « Curry de poulet au lait de coco » : Par quoi remplacer la crème ?',
      },
    ]);
  });

  it('dit un micro coupé par le système, et s’arrête au lieu de rester sourd', async () => {
    await openAloud();
    await readOut();
    expect(lastRecorder().isRecording).toBe(true);

    await act(() => {
      lastRecorder().emitStatus({ isFinished: true, hasError: true, error: 'media', url: null });
    });
    await advance(0);

    expect(screen.getByText(MICROPHONE_CUT)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Lire à voix haute' })).toBeOnTheScreen();
  });

  it('s’arrête par le haut-parleur, et quand l’appli passe en arrière-plan', async () => {
    await openAloud();
    await readOut();

    await press('Arrêter la voix');
    expect(lastRecorder().isRecording).toBe(false);
    expect(screen.getByRole('button', { name: 'Lire à voix haute' })).toBeOnTheScreen();

    await press('Lire à voix haute');
    await advance(0);
    await act(() => {
      for (const listener of appStateListeners) listener('background');
    });
    expect(screen.getByRole('button', { name: 'Lire à voix haute' })).toBeOnTheScreen();
    expect(useSpeechStore.getState().reading).toBeNull();
  });

  it('s’arrête quand on quitte le mode', async () => {
    startServer(kitchen());
    await renderRouter('./src/app', { initialUrl: `/recipes/${CURRY.id}` });
    await screen.findByTestId('recipe-content');
    await press('Cuisiner');
    await screen.findByTestId('cook-step');
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    await voiceReady();
    await press('Lire à voix haute');
    await advance(0);
    await readOut();
    expect(lastRecorder().isRecording).toBe(true);

    await press('Fermer le mode cuisine');
    await advance(0);

    expect(screen.queryByTestId('cook-step')).toBeNull();
    expect(lastRecorder().isRecording).toBe(false);
    expect(useSpeechStore.getState().reading).toBeNull();
  });
});
