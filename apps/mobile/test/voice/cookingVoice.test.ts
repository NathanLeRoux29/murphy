import { ApiError } from '../../src/api/errors';
import { COOKING_NOT_UNDERSTOOD } from '../../src/format/cooking';
import {
  COOKING_QUIET_MS,
  LISTENING_STOPPED,
  MICROPHONE_CUT,
  createCookingVoice,
  type CookingHeard,
  type CookingVoiceDeps,
} from '../../src/voice/cookingVoice';
import { ECHO_GUARD_MS, SPEECH_FAILED, type SpeakOutcome } from '../../src/voice/speech';
import { MIC_DENIED, RECOGNITION_FAILED } from '../../src/voice/notices';
import { NO_SPEECH_GIVE_UP_MS, SILENCE_END_MS } from '../../src/voice/silence';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function last<T>(list: Deferred<T>[]): Deferred<T> {
  const found = list.at(-1);
  if (found === undefined) throw new Error('Rien n’est attendu.');
  return found;
}

function setup({
  permission = 'recording',
  canListen = true,
  hear = () => Promise.resolve<CookingHeard>({ kind: 'unknown' }),
}: {
  permission?: 'recording' | 'denied';
  canListen?: boolean;
  hear?: (text: string) => Promise<CookingHeard>;
} = {}) {
  let level = 0;
  let files = 0;
  let current: string | null = null;
  const recorder = {
    start: jest.fn((): Promise<'recording' | 'denied'> => {
      if (permission === 'denied') return Promise.resolve('denied');
      files += 1;
      current = `file:///cache/rec-${String(files)}.m4a`;
      return Promise.resolve('recording');
    }),
    stop: jest.fn(() => Promise.resolve(current)),
    uri: () => current,
    read: () => ({ durationMs: 0, level }),
  };
  const transcriptions: Deferred<string>[] = [];
  const speeches: Deferred<SpeakOutcome>[] = [];
  const deps = {
    recorder,
    transcribe: jest.fn<Promise<string>, [string, AbortSignal]>(() => {
      const answer = deferred<string>();
      transcriptions.push(answer);
      return answer.promise;
    }),
    discard: jest.fn<undefined, [string]>(),
    speak: jest.fn<Promise<SpeakOutcome>, [string]>(() => {
      const answer = deferred<SpeakOutcome>();
      speeches.push(answer);
      return answer.promise;
    }),
    stopSpeaking: jest.fn(),
    canListen: () => canListen,
    hear: jest.fn(hear),
    chime: jest.fn(() => Promise.resolve()),
  } satisfies CookingVoiceDeps;
  const store = createCookingVoice(deps);
  return {
    store,
    deps,
    recorder,
    transcriptions,
    speeches,
    setLevel(next: number) {
      level = next;
    },
  };
}

type Harness = ReturnType<typeof setup>;

/** Murphy has said what he says, and the echo of his voice has died away. */
async function spoken(harness: Harness, outcome: SpeakOutcome = 'done'): Promise<void> {
  last(harness.speeches).resolve(outcome);
  await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS);
}

/** Someone says `text`, as the recognition hears it. */
async function say(harness: Harness, text: string): Promise<void> {
  harness.setLevel(0.9);
  await jest.advanceTimersByTimeAsync(1_000);
  harness.setLevel(0);
  await jest.advanceTimersByTimeAsync(SILENCE_END_MS + 200);
  last(harness.transcriptions).resolve(text);
  await jest.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('la voix du mode cuisine (#588)', () => {
  it('lit l’étape, puis écoute une fois sa voix éteinte', async () => {
    const harness = setup();

    harness.store.getState().start('Étape 1 sur 3. Émincer l’oignon.');

    expect(harness.deps.speak).toHaveBeenCalledWith('Étape 1 sur 3. Émincer l’oignon.');
    expect(harness.store.getState()).toMatchObject({ phase: 'speaking' });
    expect(harness.recorder.start).not.toHaveBeenCalled();

    await spoken(harness);

    expect(harness.deps.chime).toHaveBeenCalledTimes(1);
    expect(harness.recorder.start).toHaveBeenCalledWith({ ask: false });
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('ne montre pas l’étape lue comme une réponse : seules les réponses s’écrivent sous l’étape', async () => {
    const harness = setup({ hear: () => Promise.resolve({ kind: 'say', text: '2 oignons.' }) });
    harness.store.getState().start('Étape 1 sur 3.');
    expect(harness.store.getState().said).toBeNull();
    await spoken(harness);

    await say(harness, 'combien d’oignons');
    expect(harness.store.getState().said).toBe('2 oignons.');

    harness.store.getState().read('Étape 2 sur 3.');
    expect(harness.store.getState().said).toBeNull();
  });

  it('lit seulement, sans écouter, quand la reconnaissance n’est pas prête', async () => {
    const harness = setup({ canListen: false });

    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    expect(harness.recorder.start).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('idle');

    // Une autre étape est lue quand même.
    harness.store.getState().read('Étape 2 sur 3.');
    expect(harness.deps.speak).toHaveBeenLastCalledWith('Étape 2 sur 3.');
  });

  it('ne lit rien tant que la voix n’est pas lancée', () => {
    const harness = setup();

    harness.store.getState().read('Étape 2 sur 3.');

    expect(harness.deps.speak).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('off');
  });

  it('transcrit ce qui est dit, efface l’enregistrement, et dit la réponse de l’écran', async () => {
    const harness = setup({
      hear: () => Promise.resolve({ kind: 'say', text: '20 centilitres de lait de coco.' }),
    });
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    await say(harness, 'combien de lait de coco ?');

    expect(harness.deps.transcribe).toHaveBeenCalledWith(
      'file:///cache/rec-1.m4a',
      expect.any(AbortSignal),
    );
    expect(harness.deps.discard).toHaveBeenCalledWith('file:///cache/rec-1.m4a');
    expect(harness.deps.hear).toHaveBeenCalledWith('combien de lait de coco ?');
    expect(harness.store.getState()).toMatchObject({
      phase: 'speaking',
      heard: 'combien de lait de coco ?',
      said: '20 centilitres de lait de coco.',
    });
    expect(harness.deps.speak).toHaveBeenLastCalledWith('20 centilitres de lait de coco.');

    await spoken(harness);
    expect(harness.store.getState().phase).toBe('listening');
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
  });

  it('laisse l’écran lire l’étape où il est allé', async () => {
    const harness = setup();
    harness.deps.hear.mockImplementation(() => {
      harness.store.getState().read('Étape 2 sur 3.');
      return Promise.resolve({ kind: 'moved' });
    });
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    await say(harness, 'suivant');

    expect(harness.deps.speak).toHaveBeenLastCalledWith('Étape 2 sur 3.');
    expect(harness.deps.speak).toHaveBeenCalledTimes(2);
    expect(harness.store.getState().phase).toBe('speaking');
  });

  it('s’arrête sur « stop »', async () => {
    const harness = setup({ hear: () => Promise.resolve({ kind: 'stop' }) });
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    await say(harness, 'stop');

    expect(harness.store.getState().phase).toBe('off');
    expect(harness.deps.stopSpeaking).toHaveBeenCalled();
  });

  it('ne comprend pas une phrase : le dit, garde la phrase pour Murphy, et écoute encore', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    await say(harness, 'par quoi remplacer la crème ?');

    expect(harness.deps.speak).toHaveBeenLastCalledWith(COOKING_NOT_UNDERSTOOD);
    expect(harness.store.getState().misunderstood).toBe('par quoi remplacer la crème ?');
    await spoken(harness);
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('arrête d’écouter après deux phrases non comprises de suite', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    await say(harness, 'bla');
    await spoken(harness);
    await say(harness, 'bla bla');
    await spoken(harness);

    expect(harness.store.getState()).toMatchObject({
      phase: 'off',
      notice: LISTENING_STOPPED,
      misunderstood: 'bla bla',
    });
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
  });

  it('remet le compte à zéro après une phrase comprise', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    await say(harness, 'bla');
    await spoken(harness);
    harness.deps.hear.mockResolvedValueOnce({ kind: 'say', text: 'C’est la première étape.' });
    await say(harness, 'précédent');
    expect(harness.store.getState().misunderstood).toBeNull();
    await spoken(harness);
    await say(harness, 'bla bla');
    await spoken(harness);

    expect(harness.store.getState().phase).toBe('listening');
  });

  it('arrête d’écouter après deux minutes sans parole', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    await jest.advanceTimersByTimeAsync(NO_SPEECH_GIVE_UP_MS + 1_000);
    // L'enregistrement repart à neuf, sans le son d'ouverture, et le silence compte toujours.
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
    expect(harness.deps.chime).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('listening');

    await jest.advanceTimersByTimeAsync(COOKING_QUIET_MS);

    expect(harness.store.getState()).toMatchObject({ phase: 'off', notice: LISTENING_STOPPED });
    expect(harness.deps.discard).toHaveBeenCalled();
  });

  it('écoute encore sans rien dire quand rien n’a été entendu', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    await say(harness, '');

    expect(harness.deps.hear).not.toHaveBeenCalled();
    expect(harness.deps.speak).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('dit une reconnaissance en échec, et n’écoute plus jusqu’à la prochaine lecture', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    harness.setLevel(0.9);
    await jest.advanceTimersByTimeAsync(1_000);
    harness.setLevel(0);
    await jest.advanceTimersByTimeAsync(SILENCE_END_MS + 200);
    last(harness.transcriptions).reject(new ApiError({ kind: 'offline' }));
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.store.getState()).toMatchObject({ phase: 'idle', notice: RECOGNITION_FAILED });

    harness.store.getState().read('Étape 2 sur 3.');
    expect(harness.store.getState().notice).toBeNull();
    await spoken(harness);
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('s’arrête avec un message quand le système coupe le micro, au lieu de rester sourd', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);
    expect(harness.store.getState().phase).toBe('listening');

    harness.store.getState().interrupted();
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.store.getState()).toMatchObject({ phase: 'off', notice: MICROPHONE_CUT });
    expect(harness.deps.discard).toHaveBeenCalledWith('file:///cache/rec-1.m4a');
    await jest.advanceTimersByTimeAsync(COOKING_QUIET_MS);
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
  });

  it('ignore une coupure du micro hors de l’écoute', () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');

    harness.store.getState().interrupted();

    expect(harness.store.getState()).toMatchObject({ phase: 'speaking', notice: null });
  });

  it('dit un micro refusé', async () => {
    const harness = setup({ permission: 'denied' });
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    expect(harness.store.getState()).toMatchObject({ phase: 'idle', notice: MIC_DENIED });
  });

  it('s’arrête quand la voix échoue', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');

    await spoken(harness, 'failed');

    expect(harness.store.getState()).toMatchObject({ phase: 'off', notice: SPEECH_FAILED });
    expect(harness.recorder.start).not.toHaveBeenCalled();
  });

  it('s’arrête par le haut-parleur : lecture et écoute coupées, l’enregistrement effacé', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);

    harness.store.getState().stop();
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.store.getState().phase).toBe('off');
    expect(harness.deps.stopSpeaking).toHaveBeenCalled();
    expect(harness.recorder.stop).toHaveBeenCalled();
    expect(harness.deps.discard).toHaveBeenCalledWith('file:///cache/rec-1.m4a');

    // Plus rien ne repart.
    await jest.advanceTimersByTimeAsync(COOKING_QUIET_MS);
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
  });

  it('ignore une transcription arrivée après l’arrêt', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);
    harness.setLevel(0.9);
    await jest.advanceTimersByTimeAsync(1_000);
    harness.setLevel(0);
    await jest.advanceTimersByTimeAsync(SILENCE_END_MS + 200);

    harness.store.getState().close();
    last(harness.transcriptions).resolve('suivant');
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.hear).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('off');
  });

  it('repart à neuf : la phrase pour Murphy et le message s’effacent', async () => {
    const harness = setup();
    harness.store.getState().start('Étape 1 sur 3.');
    await spoken(harness);
    await say(harness, 'bla');
    await spoken(harness);
    harness.store.getState().stop();

    harness.store.getState().start('Étape 1 sur 3.');

    expect(harness.store.getState()).toMatchObject({
      misunderstood: null,
      notice: null,
      heard: null,
    });
  });
});
