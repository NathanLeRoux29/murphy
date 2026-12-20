import { act, renderHook } from '@testing-library/react-native';

import { DICTATION_RECORDING } from '../../src/voice/recording';
import {
  LEVEL_POLL_MS,
  useRecorderLevels,
  useVoiceRecorder,
  type VoiceRecorder,
} from '../../src/voice/useVoiceRecorder';
import { audioFake, lastRecorder, resetExpoAudio } from '../expoAudioStandIn';

beforeEach(() => {
  resetExpoAudio();
});

afterEach(() => {
  jest.useRealTimers();
});

async function renderRecorder() {
  const view = await renderHook(() => useVoiceRecorder());
  return { ...view, recorder: () => view.result.current };
}

describe('useVoiceRecorder', () => {
  it('crée un enregistreur avec les réglages de la dictée', async () => {
    await renderRecorder();

    expect(lastRecorder().options).toBe(DICTATION_RECORDING);
  });

  it('demande le micro, passe en mode enregistrement, puis enregistre', async () => {
    const { recorder } = await renderRecorder();

    let started: string | undefined;
    await act(async () => {
      started = await recorder().start();
    });

    expect(started).toBe('recording');
    expect(lastRecorder().isRecording).toBe(true);
    expect(audioFake.modes).toEqual([{ allowsRecording: true, playsInSilentMode: true }]);
    expect(recorder().uri()).toBe('file:///cache/Audio/recording-1.m4a');
  });

  it('micro déjà accordé : ne le redemande pas (Android ouvrirait sa fenêtre)', async () => {
    audioFake.granted = true;
    const { recorder } = await renderRecorder();

    let started: string | undefined;
    await act(async () => {
      started = await recorder().start();
    });

    expect(started).toBe('recording');
    expect(audioFake.permissionRequests).toBe(0);
  });

  it('demande le micro une fois : les départs suivants ne le redemandent pas', async () => {
    const { recorder } = await renderRecorder();

    await act(async () => {
      await recorder().start();
      await recorder().stop();
      await recorder().start();
    });

    expect(audioFake.permissionRequests).toBe(1);
    expect(lastRecorder().isRecording).toBe(true);
  });

  it('sans demander (`ask: false`) : un micro pas encore accordé est refusé, sans fenêtre', async () => {
    const { recorder } = await renderRecorder();

    let started: string | undefined;
    await act(async () => {
      started = await recorder().start({ ask: false });
    });

    expect(started).toBe('denied');
    expect(audioFake.permissionRequests).toBe(0);
    expect(lastRecorder().isRecording).toBe(false);
  });

  it('micro refusé : n’enregistre rien', async () => {
    audioFake.permission = 'denied';
    const { recorder } = await renderRecorder();

    let started: string | undefined;
    await act(async () => {
      started = await recorder().start();
    });

    expect(started).toBe('denied');
    expect(lastRecorder().isRecording).toBe(false);
    expect(audioFake.modes).toEqual([]);
  });

  it('un enregistreur qui ne démarre pas fait échouer le départ, et rend le mode normal', async () => {
    audioFake.prepareError = new Error('micro occupé');
    const { recorder } = await renderRecorder();

    await act(async () => {
      await expect(recorder().start()).rejects.toThrow('micro occupé');
    });

    expect(lastRecorder().isRecording).toBe(false);
    expect(audioFake.modes.at(-1)).toEqual({ allowsRecording: false });
  });

  it('arrête l’enregistrement et rend son fichier, puis le mode normal', async () => {
    const { recorder } = await renderRecorder();
    await act(async () => {
      await recorder().start();
    });

    let uri: string | null = null;
    await act(async () => {
      uri = await recorder().stop();
    });

    expect(uri).toBe('file:///cache/Audio/recording-1.m4a');
    expect(lastRecorder().isRecording).toBe(false);
    expect(audioFake.modes.at(-1)).toEqual({ allowsRecording: false });
  });

  it('arrêter sans enregistrement en cours ne rend rien', async () => {
    const { recorder } = await renderRecorder();

    let uri: string | null = 'x';
    await act(async () => {
      uri = await recorder().stop();
    });

    expect(uri).toBeNull();
    expect(lastRecorder().stops).toBe(0);
  });

  it('lit la durée et le niveau du micro', async () => {
    const { recorder } = await renderRecorder();
    await act(async () => {
      await recorder().start();
    });
    lastRecorder().durationMillis = 7_000;
    lastRecorder().metering = -30;

    expect(recorder().read()).toEqual({ durationMs: 7_000, level: 0.5 });
  });

  it('quitté pendant l’enregistrement, arrête le micro', async () => {
    const { recorder, unmount } = await renderRecorder();
    await act(async () => {
      await recorder().start();
    });

    await unmount();

    expect(lastRecorder().isRecording).toBe(false);
  });
});

describe('useVoiceRecorder interrompu par le système', () => {
  async function renderWatched() {
    const onInterrupted = jest.fn();
    const view = await renderHook(() => useVoiceRecorder({ onInterrupted }));
    return { ...view, onInterrupted, recorder: () => view.result.current };
  }

  it('prévient quand le système arrête l’enregistrement, et rend quand même le fichier', async () => {
    const { recorder, onInterrupted } = await renderWatched();
    await act(async () => {
      await recorder().start();
    });

    await act(async () => {
      lastRecorder().emitStatus({ isFinished: true, hasError: true, error: 'coupé', url: null });
      await Promise.resolve();
    });

    expect(onInterrupted).toHaveBeenCalledTimes(1);
    let file: string | null = null;
    await act(async () => {
      file = await recorder().stop();
    });
    expect(file).toBe('file:///cache/Audio/recording-1.m4a');
    // Le micro est déjà arrêté par le système : on ne l'arrête pas une seconde fois.
    expect(lastRecorder().stops).toBe(0);
    expect(audioFake.modes.at(-1)).toEqual({ allowsRecording: false });
  });

  it('la fin demandée par l’appli n’est pas une interruption', async () => {
    const { recorder, onInterrupted } = await renderWatched();
    await act(async () => {
      await recorder().start();
      await recorder().stop();
    });

    await act(async () => {
      lastRecorder().emitStatus({ isFinished: true, hasError: false, error: null, url: 'x' });
      await Promise.resolve();
    });

    expect(onInterrupted).not.toHaveBeenCalled();
  });

  it('sans enregistrement en cours, un état du système ne prévient pas', async () => {
    const { onInterrupted } = await renderWatched();

    await act(async () => {
      lastRecorder().emitStatus({ isFinished: true, hasError: true, error: 'coupé', url: null });
      await Promise.resolve();
    });

    expect(onInterrupted).not.toHaveBeenCalled();
  });
});

describe('useRecorderLevels', () => {
  function fakeRecorder(reads: { durationMs: number; level: number }[]): VoiceRecorder {
    let last = { durationMs: 0, level: 0 };
    return {
      start: jest.fn(),
      stop: jest.fn(),
      uri: () => null,
      read: () => {
        last = reads.shift() ?? last;
        return last;
      },
    };
  }

  it('relève la durée et le niveau à intervalles réguliers, le plus récent à la fin', async () => {
    jest.useFakeTimers();
    const recorder = fakeRecorder([
      { durationMs: 100, level: 0.2 },
      { durationMs: 200, level: 0.9 },
    ]);
    const { result } = await renderHook(() => useRecorderLevels(recorder, true, 4));

    expect(result.current).toEqual({ durationMs: 0, levels: [0, 0, 0, 0] });
    await act(async () => {
      jest.advanceTimersByTime(LEVEL_POLL_MS * 2);
      await Promise.resolve();
    });

    expect(result.current).toEqual({ durationMs: 200, levels: [0, 0, 0.2, 0.9] });
  });

  it('ne relève rien quand rien n’enregistre, et repart de zéro', async () => {
    jest.useFakeTimers();
    const recorder = fakeRecorder([{ durationMs: 100, level: 0.5 }]);
    const view = await renderHook(
      ({ active }: { active: boolean }) => useRecorderLevels(recorder, active, 2),
      { initialProps: { active: true } },
    );
    await act(async () => {
      jest.advanceTimersByTime(LEVEL_POLL_MS);
      await Promise.resolve();
    });
    expect(view.result.current.levels).toEqual([0, 0.5]);

    await view.rerender({ active: false });
    await act(async () => {
      jest.advanceTimersByTime(LEVEL_POLL_MS * 3);
      await Promise.resolve();
    });

    expect(view.result.current).toEqual({ durationMs: 0, levels: [0, 0] });
  });
});

describe('useVoiceRecorder, d’un rendu à l’autre', () => {
  it('rend le même objet : la barre qui le lit ne repart pas de zéro', async () => {
    const view = await renderHook(() => useVoiceRecorder());
    const first = view.result.current;

    await view.rerender({});

    expect(view.result.current).toBe(first);
  });
});
