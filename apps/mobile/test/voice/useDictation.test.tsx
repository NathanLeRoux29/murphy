import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { voiceApi } from '../../src/api';
import { ApiError } from '../../src/api/errors';
import { deleteRecording, readRecording } from '../../src/voice/files';
import { MIC_DENIED, NOTHING_HEARD, RECOGNITION_FAILED } from '../../src/voice/notices';
import { MAX_DICTATION_MS } from '../../src/voice/recording';
import { useDictation } from '../../src/voice/useDictation';
import { audioFake, lastRecorder, resetExpoAudio } from '../expoAudioStandIn';

jest.mock('../../src/voice/files', () => ({
  readRecording: jest.fn(),
  deleteRecording: jest.fn(),
}));

const FILE = 'file:///cache/Audio/recording-1.m4a';
const BYTES = new Uint8Array([1, 2, 3]);

let transcribe: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  resetExpoAudio();
  jest.mocked(readRecording).mockResolvedValue(BYTES);
  transcribe = jest.spyOn(voiceApi, 'transcribe').mockResolvedValue('Ajoute du pain.');
});

afterEach(() => {
  jest.useRealTimers();
});

async function renderDictation() {
  const onHeard = jest.fn();
  const view = await renderHook(() => useDictation(onHeard));
  return { ...view, onHeard, dictation: () => view.result.current };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

async function startRecording(dictation: () => ReturnType<typeof useDictation>): Promise<void> {
  await act(async () => {
    dictation().start();
    await Promise.resolve();
  });
  await settle();
}

describe('useDictation', () => {
  it('commence au repos, sans message', async () => {
    const { dictation } = await renderDictation();

    expect(dictation().phase).toBe('idle');
    expect(dictation().notice).toBeNull();
  });

  it('enregistre, puis à la fin envoie le son, rend le texte entendu et efface le fichier', async () => {
    const { dictation, onHeard } = await renderDictation();

    await startRecording(dictation);
    expect(dictation().phase).toBe('recording');
    expect(lastRecorder().isRecording).toBe(true);

    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    expect(readRecording).toHaveBeenCalledWith(FILE);
    expect(transcribe).toHaveBeenCalledWith(BYTES, expect.any(AbortSignal));
    expect(onHeard).toHaveBeenCalledWith('Ajoute du pain.');
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
    expect(dictation().phase).toBe('idle');
    expect(dictation().notice).toBeNull();
  });

  it('pendant la reconnaissance, est en train de transcrire', async () => {
    transcribe.mockReturnValue(new Promise(() => undefined));
    const { dictation } = await renderDictation();
    await startRecording(dictation);

    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    expect(dictation().phase).toBe('transcribing');
    expect(lastRecorder().isRecording).toBe(false);
  });

  it('micro refusé : le dit, et n’enregistre rien', async () => {
    audioFake.permission = 'denied';
    const { dictation } = await renderDictation();

    await startRecording(dictation);

    expect(dictation().phase).toBe('idle');
    expect(dictation().notice).toBe(MIC_DENIED);
  });

  it('un micro qui ne démarre pas : la reconnaissance ne répond pas', async () => {
    audioFake.prepareError = new Error('occupé');
    const { dictation } = await renderDictation();

    await startRecording(dictation);

    expect(dictation().phase).toBe('idle');
    expect(dictation().notice).toBe(RECOGNITION_FAILED);
  });

  it('rien entendu : le dit, sans toucher au texte', async () => {
    transcribe.mockResolvedValue('  ');
    const { dictation, onHeard } = await renderDictation();
    await startRecording(dictation);

    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    expect(onHeard).not.toHaveBeenCalled();
    expect(dictation().notice).toBe(NOTHING_HEARD);
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
  });

  it.each([
    ['illisible (400)', 400, 'L’enregistrement est illisible.'],
    ['trop long (400)', 400, 'L’enregistrement dépasse 2 minutes.'],
    ['trop lourd (413)', 413, 'L’enregistrement dépasse 5 Mo.'],
  ])('un son refusé par le serveur, %s : montre son message', async (_c, status, message) => {
    transcribe.mockRejectedValue(
      new ApiError({ kind: 'server', status, code: 'invalid_request', message }),
    );
    const { dictation, onHeard } = await renderDictation();
    await startRecording(dictation);

    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    expect(onHeard).not.toHaveBeenCalled();
    expect(dictation().notice).toBe(message);
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
  });

  it('un son vide (aucun octet) : rien entendu, sans rien envoyer', async () => {
    jest.mocked(readRecording).mockResolvedValue(new Uint8Array(0));
    const { dictation, onHeard } = await renderDictation();
    await startRecording(dictation);

    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    expect(transcribe).not.toHaveBeenCalled();
    expect(onHeard).not.toHaveBeenCalled();
    expect(dictation().notice).toBe(NOTHING_HEARD);
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
  });

  it.each([
    ['injoignable', new ApiError({ kind: 'offline' })],
    [
      'en panne (503)',
      new ApiError({
        kind: 'server',
        status: 503,
        code: 'unavailable',
        message: 'La reconnaissance vocale ne répond pas.',
      }),
    ],
  ])(
    'service %s : la reconnaissance ne répond pas, et le fichier est effacé',
    async (_c, error) => {
      transcribe.mockRejectedValue(error);
      const { dictation, onHeard } = await renderDictation();
      await startRecording(dictation);

      await act(async () => {
        dictation().finish();
        await Promise.resolve();
      });
      await settle();

      expect(onHeard).not.toHaveBeenCalled();
      expect(dictation().notice).toBe(RECOGNITION_FAILED);
      expect(deleteRecording).toHaveBeenCalledWith(FILE);
      expect(dictation().phase).toBe('idle');
    },
  );

  it('un fichier illisible : la reconnaissance ne répond pas, et il est effacé', async () => {
    jest.mocked(readRecording).mockRejectedValue(new Error('absent'));
    const { dictation } = await renderDictation();
    await startRecording(dictation);

    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    expect(transcribe).not.toHaveBeenCalled();
    expect(dictation().notice).toBe(RECOGNITION_FAILED);
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
  });

  it('abandonner l’enregistrement arrête le micro et efface le fichier, sans rien envoyer', async () => {
    const { dictation, onHeard } = await renderDictation();
    await startRecording(dictation);

    await act(async () => {
      dictation().cancel();
      await Promise.resolve();
    });
    await settle();

    expect(dictation().phase).toBe('idle');
    expect(lastRecorder().isRecording).toBe(false);
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
    expect(transcribe).not.toHaveBeenCalled();
    expect(onHeard).not.toHaveBeenCalled();
  });

  it('abandonner pendant la reconnaissance l’interrompt, sans message ni texte', async () => {
    let signal: AbortSignal | undefined;
    transcribe.mockImplementation((_bytes: Uint8Array, given: AbortSignal) => {
      signal = given;
      return new Promise((_resolve, reject) => {
        given.addEventListener('abort', () => {
          reject(new ApiError({ kind: 'offline' }));
        });
      });
    });
    const { dictation, onHeard } = await renderDictation();
    await startRecording(dictation);
    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    await act(async () => {
      dictation().cancel();
      await Promise.resolve();
    });
    await settle();

    expect(signal?.aborted).toBe(true);
    expect(dictation().phase).toBe('idle');
    expect(dictation().notice).toBeNull();
    expect(onHeard).not.toHaveBeenCalled();
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
  });

  it('s’arrête tout seul à 2 minutes et envoie ce qui est enregistré', async () => {
    jest.useFakeTimers();
    const { dictation, onHeard } = await renderDictation();
    await startRecording(dictation);

    await act(async () => {
      jest.advanceTimersByTime(MAX_DICTATION_MS - 1);
      await Promise.resolve();
    });
    expect(dictation().phase).toBe('recording');

    await act(async () => {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
    });
    await settle();

    expect(onHeard).toHaveBeenCalledWith('Ajoute du pain.');
    expect(dictation().phase).toBe('idle');
  });

  it('le silence ne coupe pas : toujours en train d’enregistrer après une minute muette', async () => {
    jest.useFakeTimers();
    const { dictation } = await renderDictation();
    await startRecording(dictation);
    lastRecorder().metering = -160;

    await act(async () => {
      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
    });

    expect(dictation().phase).toBe('recording');
  });

  it('une nouvelle dictée efface le message précédent', async () => {
    audioFake.permission = 'denied';
    const { dictation } = await renderDictation();
    await startRecording(dictation);
    expect(dictation().notice).toBe(MIC_DENIED);

    audioFake.permission = 'granted';
    await startRecording(dictation);

    expect(dictation().notice).toBeNull();
    expect(dictation().phase).toBe('recording');
  });

  it('efface le message sur demande', async () => {
    audioFake.permission = 'denied';
    const { dictation } = await renderDictation();
    await startRecording(dictation);

    await act(async () => {
      dictation().clearNotice();
      await Promise.resolve();
    });

    expect(dictation().notice).toBeNull();
  });

  it('quitté pendant l’enregistrement : arrête le micro et efface le fichier', async () => {
    const { dictation, unmount } = await renderDictation();
    await startRecording(dictation);

    await unmount();
    await settle();

    expect(lastRecorder().isRecording).toBe(false);
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
  });

  it('quitté pendant la reconnaissance : l’interrompt et efface le fichier', async () => {
    let signal: AbortSignal | undefined;
    transcribe.mockImplementation((_bytes: Uint8Array, given: AbortSignal) => {
      signal = given;
      return new Promise(() => undefined);
    });
    const { dictation, unmount, onHeard } = await renderDictation();
    await startRecording(dictation);
    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    await unmount();

    expect(signal?.aborted).toBe(true);
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
    expect(onHeard).not.toHaveBeenCalled();
  });

  it('quitté pendant la demande du micro : n’enregistre pas pour rien', async () => {
    const { dictation, unmount } = await renderDictation();

    await act(async () => {
      dictation().start();
      await unmount();
    });
    await settle();

    expect(lastRecorder().isRecording).toBe(false);
  });
});

/** The listeners the hook gave to `AppState`: the tests send them the changes of state. */
const appStateListeners = new Set<(state: AppStateStatus) => void>();

async function moveApp(state: AppStateStatus): Promise<void> {
  await act(async () => {
    for (const listener of appStateListeners) listener(state);
    await Promise.resolve();
  });
  await settle();
}

describe('useDictation hors de l’écran', () => {
  beforeEach(() => {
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
    jest.restoreAllMocks();
  });

  async function renderFocusable() {
    const onHeard = jest.fn();
    const view = await renderHook(
      ({ active }: { active: boolean }) => useDictation(onHeard, active),
      { initialProps: { active: true } },
    );
    return { ...view, onHeard, dictation: () => view.result.current };
  }

  it('l’écran perd le focus pendant l’enregistrement : abandonne, sans rien envoyer', async () => {
    const { dictation, rerender, onHeard } = await renderFocusable();
    await startRecording(dictation);

    await rerender({ active: false });
    await settle();

    expect(lastRecorder().isRecording).toBe(false);
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
    expect(transcribe).not.toHaveBeenCalled();
    expect(onHeard).not.toHaveBeenCalled();
    expect(dictation().phase).toBe('idle');
  });

  it('l’écran perd le focus pendant la reconnaissance : l’interrompt, sans texte', async () => {
    let signal: AbortSignal | undefined;
    transcribe.mockImplementation((_bytes: Uint8Array, given: AbortSignal) => {
      signal = given;
      return new Promise(() => undefined);
    });
    const { dictation, rerender, onHeard } = await renderFocusable();
    await startRecording(dictation);
    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    await rerender({ active: false });
    await settle();

    expect(signal?.aborted).toBe(true);
    expect(onHeard).not.toHaveBeenCalled();
    expect(dictation().phase).toBe('idle');
  });

  it('l’écran perd le focus pendant la demande du micro : n’enregistre pas', async () => {
    const { dictation, rerender } = await renderFocusable();

    await act(async () => {
      dictation().start();
      await rerender({ active: false });
    });
    await settle();

    expect(lastRecorder().isRecording).toBe(false);
    expect(dictation().phase).toBe('idle');
  });

  it('l’appli passe en arrière-plan pendant l’enregistrement : termine et garde ce qui a été dit', async () => {
    const { dictation, onHeard } = await renderFocusable();
    await startRecording(dictation);

    await moveApp('background');

    expect(lastRecorder().isRecording).toBe(false);
    expect(transcribe).toHaveBeenCalledWith(BYTES, expect.any(AbortSignal));
    expect(onHeard).toHaveBeenCalledWith('Ajoute du pain.');
    expect(deleteRecording).toHaveBeenCalledWith(FILE);
    expect(dictation().phase).toBe('idle');
  });

  it('un simple passage « inactive » ne coupe pas l’enregistrement', async () => {
    const { dictation } = await renderFocusable();
    await startRecording(dictation);

    await moveApp('inactive');

    expect(lastRecorder().isRecording).toBe(true);
    expect(dictation().phase).toBe('recording');
  });

  it('en arrière-plan au repos : rien ne se passe', async () => {
    const { dictation } = await renderFocusable();

    await moveApp('background');

    expect(transcribe).not.toHaveBeenCalled();
    expect(dictation().phase).toBe('idle');
  });

  it('un enregistrement interrompu par le système : termine avec ce qui a été dit', async () => {
    const { dictation, onHeard } = await renderFocusable();
    await startRecording(dictation);

    await act(async () => {
      lastRecorder().emitStatus({
        isFinished: true,
        hasError: true,
        error: 'The media server has crashed',
        url: null,
      });
      await Promise.resolve();
    });
    await settle();

    expect(transcribe).toHaveBeenCalled();
    expect(onHeard).toHaveBeenCalledWith('Ajoute du pain.');
    expect(dictation().phase).toBe('idle');
  });

  it('la fin normale de l’enregistrement n’est pas prise pour une interruption', async () => {
    const { dictation } = await renderFocusable();
    await startRecording(dictation);
    await act(async () => {
      dictation().finish();
      await Promise.resolve();
    });
    await settle();

    await act(async () => {
      lastRecorder().emitStatus({ isFinished: true, hasError: false, error: null, url: FILE });
      await Promise.resolve();
    });
    await settle();

    expect(transcribe).toHaveBeenCalledTimes(1);
  });
});
