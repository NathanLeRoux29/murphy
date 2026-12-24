import type { VoiceStatusResponse } from '@murphy/shared';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { AppState, type AppStateStatus } from 'react-native';

import { voiceApi } from '../../src/api';
import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { useVoiceStore } from '../../src/state/voice';
import { playMicChime } from '../../src/voice/chime';
import { readRecording } from '../../src/voice/files';
import { CARD_CONFIRMED, ECHO_GUARD_MS } from '../../src/voice/handsFree';
import { MIC_DENIED, TOO_NOISY } from '../../src/voice/notices';
import { SILENCE_END_MS } from '../../src/voice/silence';
import { SPEECH_FAILED, useSpeechStore } from '../../src/voice/speech';
import {
  ACTION_ID,
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  conversation,
  createdIssue,
  delta,
  done,
  envelope,
  fakeStream,
  hang,
  issueAction,
  json,
  message,
  serve,
  start,
  type FakeStream,
  type Request,
} from '../fakeServer';
import { audioFake, lastRecorder, resetExpoAudio, type FakePlayer } from '../expoAudioStandIn';
import { MCP_ACTION_ID, mcpAction, mcpCard } from '../mcpFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Le son d'ouverture du micro (#538) : fini aussitôt, sans lecteur, pour que les lecteurs comptés
// ici soient ceux de la voix de Murphy.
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
const NEW_ID = 'a1b2c3d4-e5f6-4789-8abc-def012345678';
const MESSAGES_PATH = `/conversations/${CONVERSATION_ID}/messages`;

const READY: VoiceStatusResponse = {
  transcription: { ready: true, model: 'whisper-small' },
  speech: { ready: true, model: 'qwen3-tts', voices: ['serena', 'aiden'], voice: 'serena' },
};

interface Server {
  requests: Request[];
  streams: FakeStream[];
}

function startServer({
  empty = false,
  failing = false,
  holdDecision = false,
}: { empty?: boolean; failing?: boolean; holdDecision?: boolean } = {}): Server {
  const streams: FakeStream[] = [];
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    if (request.path === '/voice') return hang(request);
    if (failing && request.method === 'POST')
      return envelope(429, 'rate_limited', 'Trop de messages : attends une minute.');
    if (request.method === 'GET' && request.path === '/conversations')
      return json({ conversations: empty ? [] : [conversation(CONVERSATION_ID, 'Courses')] });
    if (request.method === 'POST' && request.path === '/conversations')
      return json(conversation(NEW_ID, null), 201);
    if (request.method === 'GET' && request.path.endsWith('/messages'))
      return json({
        messages: request.path === MESSAGES_PATH ? [message('user', 'Bonjour')] : [],
      });
    if (
      request.method === 'POST' &&
      (request.path.endsWith('/messages') || request.path.endsWith('/action-turn'))
    ) {
      const stream = fakeStream(request.signal);
      streams.push(stream);
      return stream.response;
    }
    if (request.method === 'POST' && request.path === `/actions/${ACTION_ID}/decision`)
      return holdDecision ? hang(request) : json(createdIssue());
    if (request.method === 'POST' && request.path === `/actions/${MCP_ACTION_ID}/decision`)
      return json(mcpAction(mcpCard(), { state: 'done' }));
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
  return { requests, streams };
}

async function voiceReady(status: VoiceStatusResponse = READY): Promise<void> {
  await act(async () => {
    useVoiceStore.setState({ status });
    await Promise.resolve();
  });
}

async function press(label: string): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: label }));
}

/** Opens the conversation, with the voice services ready, then the hands-free mode. */
async function openHandsFree(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
  expect(await screen.findByText('Bonjour')).toBeOnTheScreen();
  await voiceReady();
  await press('Mains libres');
  expect(await screen.findByTestId('hands-free-screen')).toBeOnTheScreen();
  await act(async () => {
    await Promise.resolve();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

/** The owner speaks a moment, then keeps quiet until the end is heard. */
async function talk(): Promise<void> {
  lastRecorder().metering = -10;
  await advance(1_000);
  lastRecorder().metering = -160;
  await advance(SILENCE_END_MS + 200);
}

/** The newest player: what Murphy says now. */
function lastPlayer(): FakePlayer {
  const found = audioFake.players.at(-1);
  if (found === undefined) throw new Error('Aucun lecteur.');
  return found;
}

/** The text a player reads, from its address. */
function spokenBy(found: FakePlayer): string | null {
  const { uri } = found.source as { uri: string };
  return new URL(uri).searchParams.get('text');
}

/** Murphy reads all he has to say, piece after piece, as the players come. */
async function readAll(): Promise<void> {
  for (let piece = 0; piece < 20; piece += 1) {
    const playing = audioFake.players.find((found) => found.plays > 0 && !found.removed);
    if (playing === undefined) return;
    await act(() => {
      playing.start();
      playing.finish();
    });
  }
}

const appStateListeners = new Set<(state: AppStateStatus) => void>();
let transcribe: jest.SpyInstance;

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  resetExpoAudio();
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
  useVoiceStore.setState({ status: null });
  useSpeechStore.getState().stop();
  jest.mocked(readRecording).mockResolvedValue(new Uint8Array([1]));
  transcribe = jest.spyOn(voiceApi, 'transcribe').mockResolvedValue('Et demain ?');
  appStateListeners.clear();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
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
  jest.restoreAllMocks();
  useVoiceStore.setState({ status: null });
});

describe('entrée du mode mains libres (#415)', () => {
  it('sans service vocal, pas d’icône mains libres', async () => {
    startServer();
    await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
    expect(await screen.findByText('Bonjour')).toBeOnTheScreen();

    expect(screen.queryByRole('button', { name: 'Mains libres' })).toBeNull();
  });

  it.each([
    ['la reconnaissance seule', { ...READY, speech: { ...READY.speech, ready: false } }],
    ['la voix seule', { ...READY, transcription: { ...READY.transcription, ready: false } }],
  ])('avec %s, pas d’icône mains libres', async (_name, status) => {
    startServer();
    await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
    expect(await screen.findByText('Bonjour')).toBeOnTheScreen();

    await voiceReady(status);

    expect(screen.queryByRole('button', { name: 'Mains libres' })).toBeNull();
  });

  it('l’icône est en haut, à côté du menu des outils, sur la discussion et sur l’accueil', async () => {
    startServer({ empty: true });
    await renderRouter('./src/app', { initialUrl: '/' });
    await voiceReady();

    expect(screen.getByRole('button', { name: 'Mains libres' })).toBeOnTheScreen();
  });
});

describe('écran mains libres (#415)', () => {
  it('s’ouvre par-dessus la discussion, écoute aussitôt et garde l’écran allumé', async () => {
    startServer();
    await openHandsFree();

    expect(screen.getByText('Mains libres · Courses')).toBeOnTheScreen();
    expect(screen.getByText('Je t’écoute…')).toBeOnTheScreen();
    expect(screen.getByText('Parle, j’envoie quand tu te tais.')).toBeOnTheScreen();
    expect(screen.getByTestId('murphy-ecoute', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(lastRecorder().isRecording).toBe(true);
    // Un petit son a dit que le micro s'ouvrait (#538).
    expect(playMicChime).toHaveBeenCalled();
    expect(keptAwake).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Pause' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Terminer' })).toBeOnTheScreen();
  });

  it('le micro se demande avant d’ouvrir l’écran : la fenêtre d’Android ne le met pas en pause', async () => {
    startServer();
    // Android ouvre sa fenêtre à chaque demande, même pour un micro déjà accordé : l'appli passe
    // en arrière-plan le temps qu'elle se ferme.
    audioFake.onPermissionRequest = () => {
      for (const listener of [...appStateListeners]) {
        listener('background');
        listener('active');
      }
    };

    await openHandsFree();

    expect(audioFake.permissionRequests).toBe(1);
    expect(await screen.findByText('Je t’écoute…')).toBeOnTheScreen();
    expect(lastRecorder().isRecording).toBe(true);
    expect(screen.queryByText('En pause')).toBeNull();
  });

  it('micro refusé au bouton : l’écran le dit, sans redemander', async () => {
    startServer();
    audioFake.permission = 'denied';

    await openHandsFree();

    expect(await screen.findByText(MIC_DENIED)).toBeOnTheScreen();
    expect(audioFake.permissionRequests).toBe(1);
    expect(lastRecorder().isRecording).toBe(false);
  });

  it('parler puis se taire : envoie à voix haute, réfléchit, lit la réponse, puis réécoute', async () => {
    const server = startServer();
    await openHandsFree();

    await talk();

    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    const post = server.requests.find((r) => r.method === 'POST' && r.path === MESSAGES_PATH);
    expect(post?.body).toEqual({ content: 'Et demain ?', spoken: true });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Je réfléchis…')).toBeOnTheScreen();
    expect(screen.getByText('Et demain ?')).toBeOnTheScreen();

    server.streams[0]?.push(start, delta('Demain, jambes à la salle.'), done);

    await waitFor(() => {
      expect(audioFake.players.length).toBeGreaterThan(0);
    });
    expect(spokenBy(lastPlayer())).toBe('Demain, jambes à la salle.');
    await act(() => {
      lastPlayer().start();
    });
    expect(await screen.findByText('Murphy parle')).toBeOnTheScreen();
    expect(screen.getByText('Demain, jambes à la salle.')).toBeOnTheScreen();
    expect(screen.getByTestId('murphy-parle', { includeHiddenElements: true })).toBeOnTheScreen();

    await act(() => {
      lastPlayer().finish();
    });

    // Le micro attend que l'écho de sa voix s'éteigne : « … », pas encore « Je t'écoute » (#515).
    expect(await screen.findByText('…')).toBeOnTheScreen();
    expect(screen.queryByText('Je t’écoute…')).toBeNull();
    expect(lastRecorder().isRecording).toBe(false);
    await advance(ECHO_GUARD_MS);
    expect(lastRecorder().isRecording).toBe(true);
    expect(await screen.findByText('Je t’écoute…')).toBeOnTheScreen();
  });

  it('lit la réponse au fil du flux : la première phrase avant la fin, la suite ensuite (#521)', async () => {
    const server = startServer();
    await openHandsFree();
    await talk();
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });

    server.streams[0]?.push(start, delta('Demain, pluie à Brest. Prends un '));
    await advance(100);

    await waitFor(() => {
      expect(audioFake.players).toHaveLength(1);
    });
    expect(spokenBy(lastPlayer())).toBe('Demain, pluie à Brest.');
    expect(await screen.findByText('Murphy parle')).toBeOnTheScreen();
    const first = lastPlayer();
    await act(() => {
      first.start();
    });

    server.streams[0]?.push(delta('parapluie.'), done);
    await waitFor(() => {
      expect(audioFake.players).toHaveLength(2);
    });
    // La suite est demandée d'avance pendant que la première phrase joue, une seule fois.
    expect(spokenBy(lastPlayer())).toBe('Prends un parapluie.');
    expect(lastPlayer().plays).toBe(0);
    expect(lastRecorder().isRecording).toBe(false);

    await act(() => {
      first.finish();
    });
    expect(lastPlayer().plays).toBe(1);
    await act(() => {
      lastPlayer().start();
      lastPlayer().finish();
    });
    await advance(ECHO_GUARD_MS);
    expect(await screen.findByText('Je t’écoute…')).toBeOnTheScreen();
    expect(audioFake.players.map(spokenBy)).toEqual([
      'Demain, pluie à Brest.',
      'Prends un parapluie.',
    ]);
  });

  it('la réponse reprise depuis le début en cours de flux : la lecture repart de sa première phrase (#521)', async () => {
    const server = startServer();
    await openHandsFree();
    await talk();
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    server.streams[0]?.push(start, delta('Demain, pluie à Brest. Prends un '));
    await advance(100);
    await waitFor(() => {
      expect(audioFake.players).toHaveLength(1);
    });
    const first = lastPlayer();
    await act(() => {
      first.start();
    });

    // Un réessai remplace le texte sous la même bulle.
    const key = useMessageStore.getState().keys.at(-1) ?? '';
    const replace = (content: string, status: 'retrying' | 'streaming') => {
      const { messages } = useMessageStore.getState();
      const reply = messages[key];
      if (reply === undefined) throw new Error('Bulle absente.');
      useMessageStore.setState({ messages: { ...messages, [key]: { ...reply, content, status } } });
    };
    await act(() => {
      replace('Demain, pluie à Brest. Prends un ', 'retrying');
    });
    expect(first.removed).toBe(true);
    await act(() => {
      replace('Aujourd’hui, soleil sur Brest. Et', 'streaming');
    });

    await waitFor(() => {
      expect(audioFake.players).toHaveLength(2);
    });
    expect(spokenBy(lastPlayer())).toBe('Aujourd’hui, soleil sur Brest.');
    expect(lastPlayer().plays).toBe(1);
    expect(screen.getByText('Aujourd’hui, soleil sur Brest.')).toBeOnTheScreen();
    expect(screen.queryByText(/Demain, pluie à Brest\. Aujourd/u)).toBeNull();
  });

  it('la voix lâche pendant que la réponse arrive : le dit aussitôt, la suite n’est pas lue (#521)', async () => {
    const server = startServer();
    await openHandsFree();
    await talk();
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    server.streams[0]?.push(start, delta('Demain, pluie à Brest. Prends un '));
    await advance(100);
    await waitFor(() => {
      expect(audioFake.players).toHaveLength(1);
    });

    await act(() => {
      lastPlayer().fail();
    });

    expect(await screen.findByText(SPEECH_FAILED)).toBeOnTheScreen();
    expect(screen.queryByText('Murphy parle')).toBeNull();
    server.streams[0]?.push(delta('parapluie. Et du vent.'), done);
    await advance(100);
    await advance(ECHO_GUARD_MS);
    await waitFor(() => {
      expect(lastRecorder().isRecording).toBe(true);
    });
    expect(audioFake.players).toHaveLength(1);
  });

  it('un toucher pendant la lecture au fil du flux coupe la voix et la réponse (#521)', async () => {
    const server = startServer();
    await openHandsFree();
    await talk();
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    server.streams[0]?.push(start, delta('Demain, pluie à Brest. Prends un '));
    await advance(100);
    await waitFor(() => {
      expect(audioFake.players).toHaveLength(1);
    });
    const speaking = lastPlayer();
    await act(() => {
      speaking.start();
    });

    await press('Couper Murphy');

    expect(speaking.removed).toBe(true);
    expect(server.streams[0]?.aborted()).toBe(true);
    await advance(ECHO_GUARD_MS);
    expect(await screen.findByText('Je t’écoute…')).toBeOnTheScreen();
    expect(audioFake.players).toHaveLength(1);
  });

  it('un toucher pendant qu’il parle le coupe, et il réécoute', async () => {
    const server = startServer();
    await openHandsFree();
    await talk();
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    server.streams[0]?.push(start, delta('Demain, jambes à la salle.'), done);
    await waitFor(() => {
      expect(audioFake.players.length).toBeGreaterThan(0);
    });
    const speaking = lastPlayer();
    await act(() => {
      speaking.start();
    });

    await press('Couper Murphy');

    expect(speaking.removed).toBe(true);
    expect(await screen.findByText('Je t’écoute…')).toBeOnTheScreen();
  });

  it('Pause coupe le micro sans quitter ; Reprendre réécoute', async () => {
    startServer();
    await openHandsFree();

    await press('Pause');

    await waitFor(() => {
      expect(lastRecorder().isRecording).toBe(false);
    });
    expect(screen.getByText('En pause')).toBeOnTheScreen();
    expect(screen.getByTestId('hands-free-screen')).toBeOnTheScreen();
    // En pause, l'écran peut s'éteindre comme d'habitude (#523).
    expect(keptAwake).toBe(0);

    await press('Reprendre');

    expect(await screen.findByText('Je t’écoute…')).toBeOnTheScreen();
    await waitFor(() => {
      expect(lastRecorder().isRecording).toBe(true);
    });
    expect(keptAwake).toBeGreaterThan(0);
  });

  it('l’appli en arrière-plan : se met en pause', async () => {
    startServer();
    await openHandsFree();

    await act(async () => {
      for (const listener of appStateListeners) listener('background');
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(lastRecorder().isRecording).toBe(false);
    });
    expect(screen.getByText('En pause')).toBeOnTheScreen();
  });

  it('la réponse ne vient pas : le dit, l’air désolé, et réécoute', async () => {
    startServer({ failing: true });
    await openHandsFree();

    await talk();

    // Il le dit à voix haute (#515), puis le laisse à l'écran pendant qu'il réécoute.
    expect(await screen.findByText('Trop de messages : attends une minute.')).toBeOnTheScreen();
    expect(screen.getByTestId('murphy-desole', { includeHiddenElements: true })).toBeOnTheScreen();
    await waitFor(() => {
      expect(audioFake.players.length).toBeGreaterThan(0);
    });
    expect(spokenBy(lastPlayer())).toBe('Trop de messages : attends une minute.');
    await act(() => {
      lastPlayer().start();
      lastPlayer().finish();
    });
    await advance(ECHO_GUARD_MS);
    await waitFor(() => {
      expect(lastRecorder().isRecording).toBe(true);
    });
    expect(screen.getByText('Trop de messages : attends une minute.')).toBeOnTheScreen();
  });

  it('depuis « Nouvelle discussion », la discussion ne se crée pas : le dit et réécoute', async () => {
    startServer({ empty: true, failing: true });
    await renderRouter('./src/app', { initialUrl: '/' });
    await voiceReady();
    await press('Mains libres');
    expect(await screen.findByTestId('hands-free-screen')).toBeOnTheScreen();

    await talk();

    expect(await screen.findByText('Trop de messages : attends une minute.')).toBeOnTheScreen();
  });

  it('le système coupe le micro : se met en pause', async () => {
    startServer();
    await openHandsFree();

    await act(() => {
      lastRecorder().emitStatus({ isFinished: true, hasError: true, error: 'media', url: null });
    });

    expect(await screen.findByText('En pause')).toBeOnTheScreen();
  });

  it('Terminer revient à la discussion, où tout est écrit, et éteint le micro', async () => {
    startServer();
    await openHandsFree();

    await press('Terminer');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(lastRecorder().isRecording).toBe(false);
    expect(screen.queryByTestId('hands-free-screen')).toBeNull();
    await waitFor(() => {
      expect(keptAwake).toBe(0);
    });
  });

  it('une carte : il la lit, l’affiche, attend « oui », la confirme comme le bouton', async () => {
    const server = startServer();
    await openHandsFree();
    await talk();
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    server.streams[0]?.push(
      start,
      { type: 'action-proposed', action: issueAction() },
      delta('Je crée cette issue. Je confirme ?'),
      done,
    );
    await waitFor(() => {
      expect(audioFake.players.length).toBeGreaterThan(0);
    });

    expect(await screen.findByTestId('action-card')).toBeOnTheScreen();
    expect(screen.getByText('Réponds « oui » ou « non »')).toBeOnTheScreen();
    await readAll();
    await advance(ECHO_GUARD_MS);
    transcribe.mockResolvedValue('Oui.');
    await talk();

    await waitFor(() => {
      expect(
        server.requests.filter((r) => r.path === `/actions/${ACTION_ID}/decision`),
      ).toHaveLength(1);
    });
    const decision = server.requests.find((r) => r.path === `/actions/${ACTION_ID}/decision`);
    expect(decision?.body).toEqual({ decision: 'confirm' });
    // Le « oui » n'est pas envoyé à Murphy comme un message.
    expect(server.streams).toHaveLength(1);
    await waitFor(() => {
      expect(spokenBy(lastPlayer())).toBe(CARD_CONFIRMED);
    });
    expect(
      await screen.findByTestId('murphy-ravi', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
  });

  it('« oui » à une carte d’un service : il lit ensuite la suite de Murphy (#522)', async () => {
    const server = startServer();
    await openHandsFree();
    await talk();
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    server.streams[0]?.push(
      start,
      { type: 'action-proposed', action: mcpAction() },
      delta('Je crée la note. Je confirme ?'),
      done,
    );
    await waitFor(() => {
      expect(audioFake.players.length).toBeGreaterThan(0);
    });
    await readAll();
    await advance(ECHO_GUARD_MS);
    transcribe.mockResolvedValue('Oui.');
    await talk();
    await waitFor(() => {
      expect(spokenBy(lastPlayer())).toBe(CARD_CONFIRMED);
    });
    await act(() => {
      lastPlayer().start();
      lastPlayer().finish();
    });

    await waitFor(() => {
      expect(server.streams).toHaveLength(2);
    });
    expect(server.requests.filter((r) => r.path.endsWith('/action-turn'))).toHaveLength(1);
    expect(await screen.findByText('Je réfléchis…')).toBeOnTheScreen();
    server.streams[1]?.push(
      { type: 'start', assistantMessageId: MCP_ACTION_ID },
      delta('Ta note est créée.'),
      done,
    );
    await waitFor(() => {
      expect(spokenBy(lastPlayer())).toBe('Ta note est créée.');
    });
  });

  it('une autre discussion ouverte entre-temps (une notification) : la phrase part dans celle du mode (#522)', async () => {
    const server = startServer();
    await openHandsFree();
    await act(async () => {
      await useMessageStore.getState().open(OTHER_CONVERSATION_ID);
    });

    await talk();

    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    const posts = server.requests.filter(
      (r) => r.method === 'POST' && r.path.endsWith('/messages'),
    );
    expect(posts.map((r) => r.path)).toEqual([MESSAGES_PATH]);
    expect(useMessageStore.getState().conversationId).toBe(CONVERSATION_ID);
  });

  it('une pièce bruyante : les phrases fantômes ne partent pas, puis il se met en pause', async () => {
    const server = startServer();
    await openHandsFree();
    transcribe.mockResolvedValue('Sous-titres réalisés par la communauté d’Amara.org');

    // Chaque fois, il dit qu'il n'a rien entendu (#515), puis réécoute.
    for (let turn = 0; turn < 3; turn += 1) {
      const players = audioFake.players.length;
      await talk();
      await waitFor(() => {
        expect(audioFake.players.length).toBe(players + 1);
      });
      await act(() => {
        lastPlayer().start();
        lastPlayer().finish();
      });
      await advance(ECHO_GUARD_MS);
    }

    expect(transcribe).toHaveBeenCalledTimes(3);
    expect(server.streams).toEqual([]);
    expect(spokenBy(lastPlayer())).toBe(TOO_NOISY);
    expect(await screen.findByText(TOO_NOISY)).toBeOnTheScreen();
    expect(lastRecorder().isRecording).toBe(false);
    expect(screen.getByRole('button', { name: 'Reprendre' })).toBeOnTheScreen();
  });

  it('« oui » dit pendant qu’Annuler, touché, attend le serveur : ne confirme rien, ne dit rien', async () => {
    const server = startServer({ holdDecision: true });
    await openHandsFree();
    await talk();
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    server.streams[0]?.push(
      start,
      { type: 'action-proposed', action: issueAction() },
      delta('Je crée cette issue. Je confirme ?'),
      done,
    );
    expect(await screen.findByTestId('action-card')).toBeOnTheScreen();
    await readAll();
    await advance(ECHO_GUARD_MS);
    const players = audioFake.players.length;

    await press('Annuler');
    transcribe.mockResolvedValue('Oui.');
    await talk();
    await advance(1_000);

    const decisions = server.requests.filter((r) => r.path === `/actions/${ACTION_ID}/decision`);
    expect(decisions.map((r) => r.body)).toEqual([{ decision: 'cancel' }]);
    // Ni « C’est noté. » ni rien d'autre : la carte dit elle-même où elle en est.
    expect(audioFake.players).toHaveLength(players);
    expect(server.streams).toHaveLength(1);
    expect(screen.getByText('Je t’écoute…')).toBeOnTheScreen();
  });

  it('depuis « Nouvelle discussion », crée la conversation au premier message, puis y revient', async () => {
    const server = startServer({ empty: true });
    await renderRouter('./src/app', { initialUrl: '/' });
    await voiceReady();
    await press('Mains libres');
    expect(await screen.findByText('Mains libres · Nouvelle discussion')).toBeOnTheScreen();

    await talk();

    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    expect(
      server.requests.filter((r) => r.method === 'POST' && r.path === '/conversations'),
    ).toHaveLength(1);
    const post = server.requests.find(
      (r) => r.method === 'POST' && r.path === `/conversations/${NEW_ID}/messages`,
    );
    expect(post?.body).toEqual({ content: 'Et demain ?', spoken: true });
    // La réponse finie : la discussion ne garde plus l'écran allumé pour elle.
    server.streams[0]?.push(start, delta('Il fera beau.'), done);
    await waitFor(() => {
      expect(screen.getByText('Murphy parle')).toBeOnTheScreen();
    });

    await press('Terminer');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    // Remplacé, pas empilé : l'écran mains libres est démonté, l'écran peut s'éteindre.
    expect(screen.queryByTestId('hands-free-screen', { includeHiddenElements: true })).toBeNull();
    await waitFor(() => {
      expect(keptAwake).toBe(0);
    });
    expect(lastRecorder().isRecording).toBe(false);
  });

  it('depuis « Nouvelle discussion », Terminer sans avoir parlé revient à l’accueil', async () => {
    const server = startServer({ empty: true });
    await renderRouter('./src/app', { initialUrl: '/' });
    await voiceReady();
    await press('Mains libres');
    expect(await screen.findByTestId('hands-free-screen')).toBeOnTheScreen();

    await press('Terminer');

    await waitFor(() => {
      expect(screen).toHavePathname('/');
    });
    expect(
      server.requests.filter((r) => r.path === '/conversations' && r.method === 'POST'),
    ).toEqual([]);
  });
});
