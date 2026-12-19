import { act, renderHook } from '@testing-library/react-native';
import { AccessibilityInfo, Animated } from 'react-native';

import { createSpeechStore, soundLevel } from '../../src/voice/speech';
import { RHYTHM_AFTER_MS, useSpeechMouth } from '../../src/voice/useSpeechMouth';
import { audioFake, resetExpoAudio, type FakePlayer } from '../expoAudioStandIn';

function setup() {
  return createSpeechStore({
    source: (text) => ({ uri: `http://serveur/voice/speech?text=${text}`, headers: {} }),
  });
}

function player(index: number): FakePlayer {
  const found = audioFake.players[index];
  if (found === undefined) throw new Error(`Pas de lecteur ${String(index)}.`);
  return found;
}

/** The values the mouth was last asked to reach, in order. */
function targets(timing: jest.SpyInstance): unknown[] {
  return timing.mock.calls.map(([, config]) => (config as { toValue: unknown }).toValue);
}

let timing: jest.SpyInstance;
let loop: jest.SpyInstance;
let reduceMotion: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers();
  resetExpoAudio();
  timing = jest.spyOn(Animated, 'timing');
  loop = jest.spyOn(Animated, 'loop');
  reduceMotion = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
});

afterEach(() => {
  jest.useRealTimers();
  timing.mockRestore();
  loop.mockRestore();
  reduceMotion.mockRestore();
});

/** Lets the answer of the system on reduced motion arrive. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('la bouche de Murphy suit le son joué (#415)', () => {
  it('s’ouvre selon le volume de ce qu’il dit, sur le fil natif', async () => {
    const store = setup();
    await renderHook(() => useSpeechMouth(store));
    await settle();

    await act(async () => {
      store.getState().read('m1', 'Demain, jambes à la salle.');
      await Promise.resolve();
    });
    await act(() => {
      player(0).start();
      player(0).sample([0.3, -0.3, 0.3, -0.3]);
    });

    expect(targets(timing)).toContain(soundLevel([0.3, -0.3, 0.3, -0.3]));
    const lastCall = timing.mock.calls.at(-1) as [unknown, { useNativeDriver: boolean }];
    expect(lastCall[1].useNativeDriver).toBe(true);
  });

  it('se ferme entre deux phrases et à la fin', async () => {
    const store = setup();
    await renderHook(() => useSpeechMouth(store));
    await settle();
    await act(async () => {
      store.getState().read('m1', 'Demain, jambes à la salle.');
      await Promise.resolve();
    });
    await act(() => {
      player(0).start();
    });
    timing.mockClear();

    await act(() => {
      player(0).finish();
    });

    expect(targets(timing).at(-1)).toBe(0);
  });

  it('sans le volume du son, bouge à un rythme régulier tant qu’il y a du son', async () => {
    audioFake.samplingSupported = false;
    const store = setup();
    await renderHook(() => useSpeechMouth(store));
    await settle();
    await act(async () => {
      store.getState().read('m1', 'Demain, jambes à la salle.');
      await Promise.resolve();
    });
    await act(() => {
      player(0).start();
    });
    expect(loop).not.toHaveBeenCalled();

    await act(() => {
      jest.advanceTimersByTime(RHYTHM_AFTER_MS);
    });

    expect(loop).toHaveBeenCalledTimes(1);
    const rhythm = loop.mock.results[0]?.value as Animated.CompositeAnimation;
    const stop = jest.spyOn(rhythm, 'stop');
    await act(() => {
      player(0).finish();
    });
    expect(stop).toHaveBeenCalled();
    expect(targets(timing).at(-1)).toBe(0);
  });

  it('le volume qui arrive suffit : pas de rythme régulier', async () => {
    const store = setup();
    await renderHook(() => useSpeechMouth(store));
    await settle();
    await act(async () => {
      store.getState().read('m1', 'Demain, jambes à la salle.');
      await Promise.resolve();
    });
    await act(() => {
      player(0).start();
      player(0).sample([0.2, -0.2]);
      jest.advanceTimersByTime(RHYTHM_AFTER_MS);
    });

    expect(loop).not.toHaveBeenCalled();
  });

  it('avec moins d’animations, la bouche reste entrouverte sans bouger pendant le son', async () => {
    reduceMotion.mockResolvedValue(true);
    const store = setup();
    const { result } = await renderHook(() => useSpeechMouth(store));
    await settle();
    await act(async () => {
      store.getState().read('m1', 'Demain, jambes à la salle.');
      await Promise.resolve();
    });
    await act(() => {
      player(0).start();
      jest.advanceTimersByTime(RHYTHM_AFTER_MS);
    });

    expect(player(0).samplingEnabled).toBe(false);
    expect(loop).not.toHaveBeenCalled();
    expect(result.current).toBeInstanceOf(Animated.Value);
  });

  it('cesse d’écouter le son une fois l’écran parti', async () => {
    const store = setup();
    const { unmount } = await renderHook(() => useSpeechMouth(store));
    await settle();

    await unmount();
    await act(async () => {
      store.getState().read('m1', 'Demain, jambes à la salle.');
      await Promise.resolve();
    });

    expect(player(0).samplingEnabled).toBe(false);
  });
});
