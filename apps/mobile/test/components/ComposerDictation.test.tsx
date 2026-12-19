import type { VoiceStatusResponse } from '@murphy/shared';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { voiceApi } from '../../src/api';
import { ApiError } from '../../src/api/errors';
import { Composer } from '../../src/components/Composer';
import type { LocalPhoto } from '../../src/photos/files';
import { pickFromGallery } from '../../src/photos/picker';
import { preparePhoto } from '../../src/photos/prepare';
import { useVoiceStore } from '../../src/state/voice';
import { colors, MIN_TOUCH } from '../../src/theme';
import { deleteRecording, readRecording } from '../../src/voice/files';
import { SPEECH_FAILED, useSpeechStore } from '../../src/voice/speech';
import { LEVEL_POLL_MS } from '../../src/voice/useVoiceRecorder';
import { audioFake, lastRecorder, resetExpoAudio } from '../expoAudioStandIn';

jest.mock('../../src/voice/files', () => ({
  readRecording: jest.fn(),
  deleteRecording: jest.fn(),
}));
jest.mock('../../src/photos/picker', () => ({
  takePhoto: jest.fn(),
  pickFromGallery: jest.fn(),
}));
jest.mock('../../src/photos/prepare', () => ({
  ...jest.requireActual<object>('../../src/photos/prepare'),
  preparePhoto: jest.fn(),
}));

const READY: VoiceStatusResponse = {
  transcription: { ready: true, model: 'whisper-small' },
  speech: { ready: false, model: null, voices: [], voice: null },
};
const NOT_READY: VoiceStatusResponse = {
  transcription: { ready: false, model: 'whisper-small' },
  speech: { ready: false, model: null, voices: [], voice: null },
};

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 800 },
  insets: { top: 24, bottom: 16, left: 0, right: 0 },
};

let transcribe: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  resetExpoAudio();
  useVoiceStore.setState({ status: READY });
  jest.mocked(readRecording).mockResolvedValue(new Uint8Array([1]));
  transcribe = jest
    .spyOn(voiceApi, 'transcribe')
    .mockResolvedValue('Ajoute du pain à la liste de courses.');
});

afterEach(() => {
  useVoiceStore.setState({ status: null });
  jest.useRealTimers();
});

async function renderComposer({ replying = false, focused = true } = {}) {
  const onSend = jest.fn<boolean, [string, readonly LocalPhoto[]]>(() => true);
  const onTextChange = jest.fn();
  const bar = (shown: boolean) => (
    <SafeAreaProvider initialMetrics={METRICS}>
      <Composer
        replying={replying}
        focused={shown}
        onSend={onSend}
        onStop={jest.fn()}
        onTextChange={onTextChange}
      />
    </SafeAreaProvider>
  );
  const view = await render(bar(focused));
  return {
    ...view,
    onSend,
    onTextChange,
    setFocused: (shown: boolean) => view.rerender(bar(shown)),
  };
}

function field() {
  return screen.getByLabelText('Message pour Murphy');
}

function micButton() {
  return screen.getByRole('button', { name: 'Dicter un message' });
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

async function dictate(): Promise<void> {
  await fireEvent.press(micButton());
  await settle();
}

describe('micro de la barre de saisie', () => {
  it('champ vide : le bouton d’envoi devient un micro, sans fond blanc', async () => {
    await renderComposer();

    expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
    expect(micButton()).toBeEnabled();
    expect(micButton()).toHaveStyle({ minWidth: MIN_TOUCH, minHeight: MIN_TOUCH });
    expect(micButton()).not.toHaveStyle({ backgroundColor: colors.primaryButton });
  });

  it('dès qu’on écrit, redevient la flèche ; des espaces seuls gardent le micro', async () => {
    await renderComposer();

    await fireEvent.changeText(field(), '  ');
    expect(micButton()).toBeOnTheScreen();

    await fireEvent.changeText(field(), 'Bonjour');
    expect(screen.queryByRole('button', { name: 'Dicter un message' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeEnabled();
  });

  it('dès qu’on joint une photo, redevient la flèche', async () => {
    jest.mocked(pickFromGallery).mockResolvedValue({
      kind: 'picked',
      uris: ['file:///cache/origine-a.jpg'],
    });
    jest.mocked(preparePhoto).mockReturnValue(new Promise(() => undefined));
    await renderComposer();

    await fireEvent.press(screen.getByRole('button', { name: 'Ajouter une pièce jointe' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Choisir dans la galerie' }));
    await settle();

    expect(screen.queryByRole('button', { name: 'Dicter un message' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeOnTheScreen();
  });

  it('pendant une réponse, reste le bouton stop', async () => {
    await renderComposer({ replying: true });

    expect(screen.queryByRole('button', { name: 'Dicter un message' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Arrêter la réponse' })).toBeOnTheScreen();
  });

  it.each([
    ['avant la première lecture de GET /voice', null],
    ['quand la reconnaissance n’est pas prête', NOT_READY],
  ])('pas de micro %s : la flèche grisée d’aujourd’hui', async (_case, status) => {
    useVoiceStore.setState({ status });
    await renderComposer();

    expect(screen.queryByRole('button', { name: 'Dicter un message' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
  });
});

describe('dictée', () => {
  it('le champ devient l’enregistrement : ✕, point rouge, durée, niveau, ✓', async () => {
    await renderComposer();

    await dictate();

    expect(screen.queryByLabelText('Message pour Murphy')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ajouter une pièce jointe' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Abandonner la dictée' })).toBeOnTheScreen();
    expect(screen.getByTestId('dictation-dot')).toHaveStyle({ backgroundColor: colors.danger });
    expect(screen.getByText('0:00')).toBeOnTheScreen();
    expect(screen.getByTestId('dictation-levels')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Terminer la dictée' })).toHaveStyle({
      backgroundColor: colors.primaryButton,
    });
  });

  it('la durée et les barres suivent le micro', async () => {
    jest.useFakeTimers();
    await renderComposer();
    await dictate();
    lastRecorder().durationMillis = 7_400;
    lastRecorder().metering = 0;

    await act(async () => {
      jest.advanceTimersByTime(LEVEL_POLL_MS);
      await Promise.resolve();
    });

    expect(screen.getByText('0:07')).toBeOnTheScreen();
    expect(screen.getByLabelText('Enregistrement en cours, 0:07')).toBeOnTheScreen();
    const bars = screen.getByTestId('dictation-levels').children;
    expect(bars.at(-1)).toHaveStyle({ height: 28, backgroundColor: colors.accent });
    expect(bars.at(0)).toHaveStyle({ height: 4 });
  });

  it('✓ : une roue pendant la reconnaissance, puis le texte dans le champ et la flèche', async () => {
    let answer: (text: string) => void = () => undefined;
    transcribe.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { onTextChange } = await renderComposer();
    await dictate();

    await fireEvent.press(screen.getByRole('button', { name: 'Terminer la dictée' }));
    await settle();

    expect(screen.queryByRole('button', { name: 'Terminer la dictée' })).toBeNull();
    expect(screen.getByLabelText('Reconnaissance en cours')).toBeOnTheScreen();

    await act(async () => {
      answer('Ajoute du pain à la liste de courses.');
      await Promise.resolve();
    });
    await settle();

    expect(field()).toHaveDisplayValue('Ajoute du pain à la liste de courses.');
    expect(onTextChange).toHaveBeenCalledWith('Ajoute du pain à la liste de courses.');
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeEnabled();
    expect(deleteRecording).toHaveBeenCalledWith('file:///cache/Audio/recording-1.m4a');
  });

  it('un champ fait d’espaces : le texte dicté y prend la place, sans espace devant', async () => {
    // Le micro n'est proposé que pour un champ vide : ce qui était « écrit » n'est que du blanc.
    await renderComposer();
    await fireEvent.changeText(field(), '  \n');

    await dictate();
    await fireEvent.press(screen.getByRole('button', { name: 'Terminer la dictée' }));
    await settle();

    expect(field()).toHaveDisplayValue('Ajoute du pain à la liste de courses.');
  });

  it('dicter arrête la lecture à voix haute en cours (#414)', async () => {
    const stop = jest.spyOn(useSpeechStore.getState(), 'stop');
    await renderComposer();

    await dictate();

    expect(stop).toHaveBeenCalled();
    stop.mockRestore();
  });

  it('✕ abandonne : le champ revient, vide, sans rien envoyer', async () => {
    await renderComposer();
    await dictate();

    await fireEvent.press(screen.getByRole('button', { name: 'Abandonner la dictée' }));
    await settle();

    expect(field()).toHaveDisplayValue('');
    expect(micButton()).toBeOnTheScreen();
    expect(transcribe).not.toHaveBeenCalled();
    expect(deleteRecording).toHaveBeenCalledWith('file:///cache/Audio/recording-1.m4a');
  });

  it('l’écran caché (Réglages par-dessus) : la dictée est abandonnée, rien n’arrive dans le champ', async () => {
    const { setFocused } = await renderComposer();
    await dictate();

    await setFocused(false);
    await settle();
    await setFocused(true);
    await settle();

    expect(field()).toHaveDisplayValue('');
    expect(micButton()).toBeOnTheScreen();
    expect(transcribe).not.toHaveBeenCalled();
    expect(lastRecorder().isRecording).toBe(false);
    expect(deleteRecording).toHaveBeenCalledWith('file:///cache/Audio/recording-1.m4a');
  });

  it('micro refusé : le dit sous le champ, en rose sur fond rouge sombre', async () => {
    audioFake.permission = 'denied';
    await renderComposer();

    await dictate();

    const notice = screen.getByText('Micro refusé : autorise-le dans les réglages d’Android.');
    expect(notice).toHaveStyle({ color: colors.dangerSoft });
    expect(field()).toBeOnTheScreen();
  });

  it('rien entendu : le dit, et le message part dès qu’on écrit', async () => {
    transcribe.mockResolvedValue('');
    await renderComposer();
    await dictate();

    await fireEvent.press(screen.getByRole('button', { name: 'Terminer la dictée' }));
    await settle();

    expect(screen.getByText('Je n’ai rien entendu.')).toBeOnTheScreen();
    await fireEvent.changeText(field(), 'B');
    expect(screen.queryByText('Je n’ai rien entendu.')).toBeNull();
  });

  it('reconnaissance en panne : propose de réessayer ou d’écrire', async () => {
    transcribe.mockRejectedValue(new ApiError({ kind: 'offline' }));
    await renderComposer();
    await dictate();

    await fireEvent.press(screen.getByRole('button', { name: 'Terminer la dictée' }));
    await settle();

    expect(
      screen.getByText('La reconnaissance vocale ne répond pas. Réessaie ou écris ton message.'),
    ).toBeOnTheScreen();
    expect(micButton()).toBeOnTheScreen();
  });
});

describe('lecture à voix haute impossible (#414)', () => {
  afterEach(() => {
    useSpeechStore.setState({ notice: null });
  });

  it('le dit sous le champ, et le message part dès qu’on écrit', async () => {
    await renderComposer();

    await act(() => {
      useSpeechStore.setState({ notice: SPEECH_FAILED });
    });

    expect(screen.getByText(SPEECH_FAILED)).toHaveStyle({ color: colors.dangerSoft });
    await fireEvent.changeText(field(), 'B');
    expect(screen.queryByText(SPEECH_FAILED)).toBeNull();
  });
});
