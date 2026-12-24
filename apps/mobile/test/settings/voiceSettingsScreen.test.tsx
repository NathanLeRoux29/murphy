import type { VoiceStatusResponse } from '@murphy/shared';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useVoiceStore } from '../../src/state/voice';
import { colors, MIN_TOUCH, spacing } from '../../src/theme';
import { SPEECH_FAILED, useSpeechStore } from '../../src/voice/speech';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { scrollBottomPadding } from '../scrollContent';
import { resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Un téléphone en navigation par boutons, dessiné bord à bord : le bas du défilement en dépend.
const INSETS = { top: 24, bottom: 48, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));

const fetchMock = jest.mocked(appFetch);

const READY: VoiceStatusResponse = {
  transcription: { ready: true, model: 'deepdml/faster-whisper-large-v3-turbo-ct2' },
  speech: {
    ready: true,
    model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice',
    voices: ['Serena', 'Aiden'],
    voice: 'Serena',
  },
};
const NO_VOICE: VoiceStatusResponse = {
  transcription: { ready: true, model: 'Systran/faster-whisper-small' },
  speech: { ready: false, model: null, voices: [], voice: null },
};
const NOTHING: VoiceStatusResponse = {
  transcription: { ready: false, model: null },
  speech: { ready: false, model: null, voices: [], voice: null },
};

const PRIVACY = 'Ce que tu dis sert seulement à écrire ton message : le son n’est pas gardé.';
const NO_VOICE_TEXT =
  'Le serveur ne fait pas tourner de voix : tu peux dicter, mais Murphy ne lit pas ses réponses.';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/**
 * Le serveur de la voix : `GET /voice` rend `status`, `GET /settings/voice` la voix gardée, `PUT`
 * la remplace, sauf si `onPut` répond autre chose. Les autres routes sont injoignables.
 */
function voiceServer(
  status: VoiceStatusResponse,
  stored = 'Serena',
  onPut?: (voice: string) => Promise<Response>,
): { puts: string[] } {
  let kept = stored;
  const puts: string[] = [];
  fetchMock.mockImplementation((input, init) => {
    const path = new URL(input as string).pathname;
    if (path === '/voice') return Promise.resolve(json(status));
    if (path !== '/settings/voice') return Promise.reject(new TypeError('Network request failed'));
    if ((init?.method ?? 'GET') === 'PUT') {
      const { voice } = JSON.parse(init?.body as string) as { voice: string };
      puts.push(voice);
      if (onPut) return onPut(voice);
      kept = voice;
    }
    return Promise.resolve(json({ voice: kept }));
  });
  return { puts };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

async function openScreen(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/voice-settings' });
  await screen.findByTestId('voice-settings-screen');
  await settle();
}

function option(name: string) {
  return screen.getByRole('radio', { name });
}

const read = jest.fn();
const stop = jest.fn();

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  fetchMock.mockReset();
  resetSecureStore();
  seedSettings();
  useSettingsStore.setState({ settings: undefined });
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  useVoiceStore.setState({ status: null });
  read.mockClear();
  stop.mockClear();
  useSpeechStore.setState({ reading: null, notice: null, read, stop });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('écran Voix (#414)', () => {
  it('laisse la place à la barre de navigation sous le défilement (#500)', async () => {
    voiceServer(READY);
    await openScreen();
    await screen.findByText('Voix de Murphy');

    expect(scrollBottomPadding('voice-settings-screen')).toBe(INSETS.bottom + spacing[4]);
  });

  it('relit l’état de la voix à l’ouverture, sans cache', async () => {
    voiceServer(READY);
    useVoiceStore.setState({ status: NOTHING });

    await openScreen();

    expect(await screen.findByText('Voix de Murphy')).toBeOnTheScreen();
  });

  it('montre Serena et Aiden, la voix gardée choisie, avec ▶ pour chacune', async () => {
    voiceServer(READY, 'Aiden');

    await openScreen();

    expect(screen.getByText('Voix de Murphy')).toBeOnTheScreen();
    expect(option('Serena, voix de femme')).not.toBeChecked();
    expect(option('Aiden, voix d’homme')).toBeChecked();
    expect(option('Aiden, voix d’homme')).toHaveStyle({ borderColor: colors.accent });
    expect(screen.getByRole('button', { name: 'Écouter Serena' })).toHaveStyle({
      minWidth: MIN_TOUCH,
      minHeight: MIN_TOUCH,
    });
    expect(screen.getByRole('button', { name: 'Écouter Aiden' })).toBeOnTheScreen();
  });

  it('dit l’état des services, avec le nom des modèles et la pastille verte', async () => {
    voiceServer(READY);

    await openScreen();

    expect(screen.getByText('Sur ce serveur')).toBeOnTheScreen();
    expect(
      screen.getByText('Reconnaissance : prête · faster-whisper-large-v3-turbo-ct2'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Voix : prête · Qwen3-TTS-12Hz-1.7B-CustomVoice')).toBeOnTheScreen();
    expect(screen.getByTestId('voice-state-transcription-dot')).toHaveStyle({
      backgroundColor: colors.success,
    });
    expect(screen.getByTestId('voice-state-speech-dot')).toHaveStyle({
      backgroundColor: colors.success,
    });
    expect(screen.getByText(PRIVACY)).toBeOnTheScreen();
    expect(screen.queryByText(NO_VOICE_TEXT)).toBeNull();
  });

  it('choisir Aiden l’enregistre sur le serveur', async () => {
    const server = voiceServer(READY);
    await openScreen();

    await fireEvent.press(option('Aiden, voix d’homme'));
    await settle();

    expect(server.puts).toEqual(['Aiden']);
    expect(option('Aiden, voix d’homme')).toBeChecked();
    expect(option('Serena, voix de femme')).not.toBeChecked();
  });

  it('un choix refusé revient à la voix d’avant, et dit pourquoi', async () => {
    voiceServer(READY, 'Serena', () =>
      Promise.resolve(json({ error: { code: 'invalid_request', message: 'Voix inconnue.' } }, 400)),
    );
    await openScreen();

    await fireEvent.press(option('Aiden, voix d’homme'));
    await settle();

    expect(option('Serena, voix de femme')).toBeChecked();
    expect(screen.getByText('Réglage non enregistré. Voix inconnue.')).toBeOnTheScreen();
  });

  it('▶ fait dire une phrase d’essai dans cette voix ; le carré l’arrête', async () => {
    voiceServer(READY);
    await openScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Écouter Aiden' }));
    expect(read).toHaveBeenCalledWith(
      'essai-voix:Aiden',
      'Bonjour, je suis Murphy. C’est avec cette voix que je te lirai mes réponses.',
      'Aiden',
    );

    await act(() => {
      useSpeechStore.setState({ reading: 'essai-voix:Aiden' });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Arrêter l’essai' }));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Écouter Serena' })).toBeOnTheScreen();
  });

  it('une phrase d’essai que la voix ne peut pas dire : le dit sur l’écran', async () => {
    voiceServer(READY);
    await openScreen();

    await act(() => {
      useSpeechStore.setState({ notice: SPEECH_FAILED });
    });

    expect(screen.getByText(SPEECH_FAILED)).toHaveStyle({ color: colors.danger });
  });

  it('sans voix : pas de choix, « Voix : indisponible » en rouge, et la dictée reste', async () => {
    voiceServer(NO_VOICE);

    await openScreen();

    expect(screen.queryByText('Voix de Murphy')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByText('Reconnaissance : prête · faster-whisper-small')).toBeOnTheScreen();
    expect(screen.getByText('Voix : indisponible')).toBeOnTheScreen();
    expect(screen.getByTestId('voice-state-speech-dot')).toHaveStyle({
      backgroundColor: colors.danger,
    });
    expect(screen.getByText(NO_VOICE_TEXT)).toBeOnTheScreen();
    expect(screen.queryByText(PRIVACY)).toBeNull();
  });

  it('sans aucun service : les deux indisponibles, sans phrase', async () => {
    voiceServer(NOTHING);

    await openScreen();

    expect(screen.getByText('Reconnaissance : indisponible')).toBeOnTheScreen();
    expect(screen.getByText('Voix : indisponible')).toBeOnTheScreen();
    expect(screen.queryByText(NO_VOICE_TEXT)).toBeNull();
    expect(screen.queryByText(PRIVACY)).toBeNull();
  });

  it('serveur injoignable avant la première lecture : attend, sans rien dire de faux', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));

    await openScreen();

    expect(screen.getByText('Chargement…')).toBeOnTheScreen();
  });

  it('quitter l’écran arrête la phrase d’essai', async () => {
    voiceServer(READY);
    await renderRouter('./src/app', { initialUrl: '/settings' });
    await fireEvent.press(await screen.findByRole('button', { name: 'Voix' }));
    await screen.findByTestId('voice-settings-screen');
    await act(() => {
      useSpeechStore.setState({ reading: 'essai-voix:Serena' });
    });

    await act(() => {
      router.back();
    });
    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });

    await waitFor(() => {
      expect(stop).toHaveBeenCalled();
    });
  });
});

describe('ligne Voix des Réglages (#414)', () => {
  it('sous « Briefing du matin », ouvre l’écran Voix', async () => {
    voiceServer(READY);
    await renderRouter('./src/app', { initialUrl: '/settings' });

    const names = (await screen.findAllByRole('button')).map(
      (element) => element.props['accessibilityLabel'] as string,
    );
    const briefing = names.findIndex((name) => name.startsWith('Briefing du matin'));
    expect(names[briefing + 1]).toBe('Voix');

    await fireEvent.press(screen.getByRole('button', { name: 'Voix' }));
    expect(await screen.findByTestId('voice-settings-screen')).toBeOnTheScreen();
  });
});
