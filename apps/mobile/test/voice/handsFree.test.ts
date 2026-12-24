import { speechSentences } from '@murphy/shared';

import { ApiError } from '../../src/api/errors';
import {
  CARD_CANCELLED,
  CARD_CONFIRMED,
  CARD_LEFT,
  createHandsFree,
  ECHO_GUARD_MS,
  IDLE_PAUSE_MS,
  IDLE_PAUSED,
  IGNORED_BEFORE_PAUSE,
  LATER_IN_WRITING,
  LONG_REPLY_CHARS,
  NOT_UNDERSTOOD,
  spokenPart,
  spokenSentences,
  type DecideOutcome,
  type HandsFreeDeps,
  type ReplyOutcome,
  type SpeakOutcome,
} from '../../src/voice/handsFree';
import {
  KEEPS_FAILING,
  MIC_DENIED,
  NOTHING_HEARD,
  RECOGNITION_FAILED,
  TOO_NOISY,
} from '../../src/voice/notices';
import { NO_SPEECH_GIVE_UP_MS, SILENCE_END_MS } from '../../src/voice/silence';
import { SPEECH_FAILED } from '../../src/voice/speech';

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

/** The last of a list of deferred answers: the one the loop waits for now. */
function last<T>(list: Deferred<T>[]): Deferred<T> {
  const found = list.at(-1);
  if (found === undefined) throw new Error('Rien n’est attendu.');
  return found;
}

function setup({ permission = 'recording' }: { permission?: 'recording' | 'denied' } = {}) {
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
  const signals: AbortSignal[] = [];
  const replies: Deferred<ReplyOutcome>[] = [];
  const speeches: Deferred<SpeakOutcome>[] = [];
  const decisions: Deferred<DecideOutcome>[] = [];
  const chains: Deferred<ReplyOutcome>[] = [];
  let chaining = false;
  const pending = new Set<string>();
  const deps = {
    recorder,
    transcribe: jest.fn((_uri: string, signal: AbortSignal) => {
      signals.push(signal);
      const answer = deferred<string>();
      transcriptions.push(answer);
      return answer.promise;
    }),
    discard: jest.fn<undefined, [string]>(),
    send: jest.fn<Promise<ReplyOutcome>, [string, (said: string | null) => void]>(() => {
      const answer = deferred<ReplyOutcome>();
      replies.push(answer);
      return answer.promise;
    }),
    stopReply: jest.fn(),
    speak: jest.fn<Promise<SpeakOutcome>, [string]>(() => {
      const answer = deferred<SpeakOutcome>();
      speeches.push(answer);
      return answer.promise;
    }),
    stopSpeaking: jest.fn(),
    decide: jest.fn<Promise<DecideOutcome>, [readonly string[], 'confirm' | 'cancel']>(() => {
      const answer = deferred<DecideOutcome>();
      decisions.push(answer);
      return answer.promise;
    }),
    stillPending: (id: string) => pending.has(id),
    followUp: jest.fn<Promise<ReplyOutcome> | null, []>(() => {
      if (!chaining) return null;
      const answer = deferred<ReplyOutcome>();
      chains.push(answer);
      return answer.promise;
    }),
    onLevel: jest.fn<undefined, [number]>(),
    buzz: jest.fn(),
    chime: jest.fn(() => Promise.resolve()),
  } satisfies HandsFreeDeps;
  const store = createHandsFree(deps);
  return {
    store,
    deps,
    recorder,
    transcriptions,
    signals,
    replies,
    speeches,
    decisions,
    chains,
    pending,
    setLevel(next: number) {
      level = next;
    },
    /** The next decisions start a turn of Murphy (a card of a service, a week validated). */
    chain() {
      chaining = true;
    },
  };
}

type Harness = ReturnType<typeof setup>;

/** Someone speaks for `ms`, then keeps quiet until the end of what they said is heard. */
async function speak(harness: Harness, ms = 1_000): Promise<void> {
  harness.setLevel(0.9);
  await jest.advanceTimersByTimeAsync(ms);
  harness.setLevel(0);
  await jest.advanceTimersByTimeAsync(SILENCE_END_MS + 200);
}

/** Starts the loop, and lets the microphone open. */
async function open(harness: Harness): Promise<void> {
  harness.store.getState().start();
  await jest.advanceTimersByTimeAsync(0);
}

/** Says `text`, as the recognition hears it. */
async function say(harness: Harness, text: string): Promise<void> {
  await speak(harness);
  last(harness.transcriptions).resolve(text);
  await jest.advanceTimersByTimeAsync(0);
}

/** Murphy answers `text`, with the cards `pending`. */
async function reply(
  harness: Harness,
  text: string,
  pending: { id: string; strict?: boolean }[] = [],
): Promise<void> {
  for (const card of pending) harness.pending.add(card.id);
  last(harness.replies).resolve({
    kind: 'reply',
    text,
    pending: pending.map((card) => ({ id: card.id, strict: card.strict ?? false })),
  });
  await jest.advanceTimersByTimeAsync(0);
}

/** Murphy has finished saying what he says, and the echo of his voice has died away. */
async function spoken(harness: Harness, outcome: SpeakOutcome = 'done'): Promise<void> {
  last(harness.speeches).resolve(outcome);
  await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS);
}

const DECIDED: DecideOutcome = { kind: 'decided' };

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('mains libres : la boucle (#415)', () => {
  it('écoute dès l’ouverture, l’air attentif', async () => {
    const harness = setup();

    await open(harness);

    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
    expect(harness.store.getState()).toMatchObject({ phase: 'listening', mood: 'ecoute' });
  });

  it('donne le niveau du micro aux anneaux, à chaque lecture', async () => {
    const harness = setup();
    await open(harness);

    harness.setLevel(0.7);
    await jest.advanceTimersByTimeAsync(300);

    expect(harness.deps.onLevel).toHaveBeenLastCalledWith(0.7);
  });

  it('attend tant que personne ne parle, sans rien envoyer', async () => {
    const harness = setup();
    await open(harness);

    await jest.advanceTimersByTimeAsync(10_000);

    expect(harness.deps.transcribe).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('après environ 1,5 s de silence, fait écrire ce qui a été dit, puis l’envoie', async () => {
    const harness = setup();
    await open(harness);

    await speak(harness);

    expect(harness.recorder.stop).toHaveBeenCalledTimes(1);
    expect(harness.deps.transcribe).toHaveBeenCalledWith(
      'file:///cache/rec-1.m4a',
      expect.any(AbortSignal),
    );
    expect(harness.store.getState()).toMatchObject({ phase: 'thinking', mood: 'reflechit' });

    last(harness.transcriptions).resolve('Et demain, j’ai quoi comme séance ?');
    await jest.advanceTimersByTimeAsync(0);

    // Le son n'est jamais gardé.
    expect(harness.deps.discard).toHaveBeenCalledWith('file:///cache/rec-1.m4a');
    expect(harness.deps.send).toHaveBeenCalledWith(
      'Et demain, j’ai quoi comme séance ?',
      expect.any(Function),
    );
    expect(harness.store.getState()).toMatchObject({
      phase: 'thinking',
      mood: 'reflechit',
      heard: 'Et demain, j’ai quoi comme séance ?',
    });
  });

  it('lit la réponse, la bouche en mouvement, puis se remet à écouter', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');

    await reply(harness, 'Demain, jambes à la salle à dix-huit heures trente.');

    expect(harness.deps.speak).toHaveBeenCalledWith(
      'Demain, jambes à la salle à dix-huit heures trente.',
    );
    expect(harness.store.getState()).toMatchObject({
      phase: 'speaking',
      mood: 'parle',
      said: 'Demain, jambes à la salle à dix-huit heures trente.',
    });

    await spoken(harness);

    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
    expect(harness.store.getState()).toMatchObject({ phase: 'listening', mood: 'ecoute' });
  });

  it('une réponse sans texte : se remet à écouter sans rien lire', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');

    await reply(harness, '  ');

    expect(harness.deps.speak).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('rien entendu : le dit, l’air désolé, et réécoute ; la voix suivante efface le message', async () => {
    const harness = setup();
    await open(harness);

    await say(harness, '   ');

    expect(harness.deps.send).not.toHaveBeenCalled();
    // Dit à voix haute (#515), puis à l'écran pendant qu'il réécoute.
    expect(harness.deps.speak).toHaveBeenLastCalledWith(NOTHING_HEARD);
    expect(harness.store.getState()).toMatchObject({
      phase: 'speaking',
      mood: 'desole',
      said: NOTHING_HEARD,
      notice: null,
    });
    await spoken(harness);
    expect(harness.store.getState()).toMatchObject({
      phase: 'listening',
      mood: 'desole',
      notice: NOTHING_HEARD,
    });

    harness.setLevel(0.9);
    await jest.advanceTimersByTimeAsync(500);

    expect(harness.store.getState()).toMatchObject({ mood: 'ecoute', notice: null });
  });

  it('la reconnaissance ne répond pas : le dit et réécoute', async () => {
    const harness = setup();
    await open(harness);
    await speak(harness);

    last(harness.transcriptions).reject(new TypeError('Network request failed'));
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.discard).toHaveBeenCalledWith('file:///cache/rec-1.m4a');
    expect(harness.deps.speak).toHaveBeenLastCalledWith(RECOGNITION_FAILED);
    await spoken(harness);
    expect(harness.store.getState()).toMatchObject({
      phase: 'listening',
      mood: 'desole',
      notice: RECOGNITION_FAILED,
    });
  });

  it('un son refusé par le serveur : dit son message à lui', async () => {
    const harness = setup();
    await open(harness);
    await speak(harness);

    last(harness.transcriptions).reject(
      new ApiError({
        kind: 'server',
        status: 413,
        code: 'invalid_request',
        message: 'Ce son est trop lourd.',
      }),
    );
    await jest.advanceTimersByTimeAsync(0);
    await spoken(harness);

    expect(harness.store.getState().notice).toBe('Ce son est trop lourd.');
  });

  it('la réponse échoue : dit pourquoi, l’air désolé, et réécoute', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');

    last(harness.replies).resolve({ kind: 'failed', notice: 'Murphy ne répond pas.' });
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.speak).toHaveBeenLastCalledWith('Murphy ne répond pas.');
    await spoken(harness);
    expect(harness.store.getState()).toMatchObject({
      phase: 'listening',
      mood: 'desole',
      notice: 'Murphy ne répond pas.',
    });
  });

  it('la voix ne peut pas lire la réponse : le dit et réécoute', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');
    await reply(harness, 'Demain, jambes.');

    await spoken(harness, 'failed');

    expect(harness.store.getState()).toMatchObject({
      phase: 'listening',
      notice: SPEECH_FAILED,
    });
    // La voix en panne ne peut pas le dire : une vibration le signale (#515).
    expect(harness.deps.buzz).toHaveBeenCalledTimes(1);
    expect(harness.deps.speak).toHaveBeenCalledTimes(1);
  });

  it('la voix ne peut pas non plus dire l’erreur : une vibration, et le message à l’écran (#515)', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');
    last(harness.replies).resolve({ kind: 'failed', notice: 'Murphy ne répond pas.' });
    await jest.advanceTimersByTimeAsync(0);

    await spoken(harness, 'failed');

    expect(harness.deps.buzz).toHaveBeenCalledTimes(1);
    expect(harness.store.getState()).toMatchObject({
      phase: 'listening',
      notice: 'Murphy ne répond pas.',
    });
  });

  it('« Je t’écoute » seulement une fois le micro ouvert : « … » avant (#515)', async () => {
    const harness = setup();
    let opened: (value: 'recording') => void = () => undefined;
    harness.recorder.start.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          opened = resolve;
        }),
    );

    harness.store.getState().start();
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.store.getState().phase).toBe('opening');

    opened('recording');
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.store.getState()).toMatchObject({ phase: 'listening', mood: 'ecoute' });
  });

  it('un petit son dit que le micro s’ouvre : joué jusqu’au bout avant d’enregistrer (#538)', async () => {
    const harness = setup();
    let ended: () => void = () => undefined;
    harness.deps.chime.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          ended = resolve;
        }),
    );

    harness.store.getState().start();
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.deps.chime).toHaveBeenCalledTimes(1);
    // Le micro n'entend pas le son : il ne s'ouvre qu'une fois le son fini.
    expect(harness.recorder.start).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('opening');

    ended();
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('après sa voix, le son part pendant l’attente de l’écho, sans l’allonger (#538)', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Quel temps fait-il ?');
    await reply(harness, 'Il fait beau.');
    harness.deps.chime.mockClear();

    last(harness.speeches).resolve('done');
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.deps.chime).toHaveBeenCalledTimes(1);
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
  });

  it('un son qui ne peut pas jouer n’empêche pas d’écouter (#538)', async () => {
    const harness = setup();
    harness.deps.chime.mockImplementationOnce(() => Promise.reject(new Error('Pas de son.')));

    await open(harness);

    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('personne ne parle longtemps : l’enregistrement repart de zéro, sans rien envoyer', async () => {
    const harness = setup();
    await open(harness);

    await jest.advanceTimersByTimeAsync(NO_SPEECH_GIVE_UP_MS + 200);

    expect(harness.deps.transcribe).not.toHaveBeenCalled();
    expect(harness.deps.discard).toHaveBeenCalledWith('file:///cache/rec-1.m4a');
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
    // La même écoute qui continue : le son ne revient pas (#538).
    expect(harness.deps.chime).toHaveBeenCalledTimes(1);
  });

  it('micro refusé : le dit, l’air désolé, et attend', async () => {
    const harness = setup({ permission: 'denied' });

    await open(harness);

    expect(harness.store.getState()).toMatchObject({
      phase: 'paused',
      mood: 'desole',
      notice: MIC_DENIED,
    });
  });

  it('le micro ne démarre pas : le dit et attend', async () => {
    const harness = setup();
    harness.recorder.start.mockRejectedValueOnce(new Error('prepare'));

    await open(harness);

    expect(harness.store.getState()).toMatchObject({
      phase: 'paused',
      notice: RECOGNITION_FAILED,
    });
  });
});

describe('mains libres : toucher, Pause et Terminer (#415)', () => {
  it('un toucher pendant qu’il parle le coupe, et il réécoute', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');
    await reply(harness, 'Demain, jambes.');

    harness.store.getState().interrupt();
    await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS);

    expect(harness.deps.stopSpeaking).toHaveBeenCalled();
    expect(harness.store.getState()).toMatchObject({ phase: 'listening', mood: 'ecoute' });
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);

    // La fin de la lecture coupée ne relance rien.
    await spoken(harness, 'stopped');
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
  });

  it('après sa voix, le micro attend que l’écho s’éteigne avant de s’ouvrir', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');
    await reply(harness, 'Demain, jambes.');

    last(harness.speeches).resolve('done');
    await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS - 1);

    // La fin de sa voix n'est pas enregistrée : elle pourrait s'entendre « oui ». Pas encore
    // « Je t'écoute » : ce qui est dit avant l'ouverture du micro serait perdu (#515).
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('opening');
    await jest.advanceTimersByTimeAsync(1);
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('coupé au toucher pendant qu’il parle : le micro attend aussi que l’écho s’éteigne', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');
    await reply(harness, 'Demain, jambes.');

    harness.store.getState().interrupt();
    await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS - 1);

    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
  });

  it('Pause pendant l’attente de l’écho : le micro ne s’ouvre pas', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');
    await reply(harness, 'Demain, jambes.');
    last(harness.speeches).resolve('done');
    await jest.advanceTimersByTimeAsync(0);

    harness.store.getState().pause();
    await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS * 2);

    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('paused');
  });

  it('un toucher pendant qu’il réfléchit arrête la réponse, et il réécoute', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');

    harness.store.getState().interrupt();
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.stopReply).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('listening');

    // La réponse arrêtée ne se lit pas.
    await reply(harness, 'Demain, jambes.');
    expect(harness.deps.speak).not.toHaveBeenCalled();
  });

  it('un toucher pendant la reconnaissance l’abandonne, et il réécoute', async () => {
    const harness = setup();
    await open(harness);
    await speak(harness);

    harness.store.getState().interrupt();
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.signals[0]?.aborted).toBe(true);
    expect(harness.deps.stopReply).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('un toucher pendant qu’il écoute ne fait rien', async () => {
    const harness = setup();
    await open(harness);

    harness.store.getState().interrupt();
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.recorder.stop).not.toHaveBeenCalled();
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
  });

  it('Pause coupe le micro sans quitter, et jette le son ; Reprendre réécoute', async () => {
    const harness = setup();
    await open(harness);

    harness.store.getState().pause();
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.recorder.stop).toHaveBeenCalledTimes(1);
    expect(harness.deps.discard).toHaveBeenCalledWith('file:///cache/rec-1.m4a');
    expect(harness.store.getState()).toMatchObject({ phase: 'paused', mood: 'content' });

    // En pause, le silence ne déclenche rien.
    await speak(harness);
    expect(harness.deps.transcribe).not.toHaveBeenCalled();

    harness.store.getState().resume();
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.store.getState().phase).toBe('listening');
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
  });

  it('Pause pendant qu’il parle : il se tait', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');
    await reply(harness, 'Demain, jambes.');

    harness.store.getState().pause();

    expect(harness.deps.stopSpeaking).toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('paused');
    await spoken(harness, 'stopped');
    expect(harness.store.getState().phase).toBe('paused');
  });

  it('Terminer arrête tout : plus rien ne suit, ni lecture ni écoute', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');

    harness.store.getState().close();
    await reply(harness, 'Demain, jambes.');
    await jest.advanceTimersByTimeAsync(5_000);

    expect(harness.deps.speak).not.toHaveBeenCalled();
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
    harness.store.getState().resume();
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
  });

  it('Terminer pendant l’écoute arrête le micro et jette le son', async () => {
    const harness = setup();
    await open(harness);

    harness.store.getState().close();
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.recorder.stop).toHaveBeenCalledTimes(1);
    expect(harness.deps.discard).toHaveBeenCalledWith('file:///cache/rec-1.m4a');
  });

  it('Pause puis Reprendre aussitôt : le micro ne s’ouvre qu’une fois à la fois', async () => {
    const harness = setup();
    let opening: (value: 'recording') => void = () => undefined;
    harness.recorder.start.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          opening = resolve;
        }),
    );
    harness.store.getState().start();
    await jest.advanceTimersByTimeAsync(0);
    harness.store.getState().pause();
    harness.store.getState().resume();
    await jest.advanceTimersByTimeAsync(0);

    // Le second démarrage attend la fin du premier, refermé : jamais deux à la fois.
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);
    opening('recording');
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.recorder.stop).toHaveBeenCalledTimes(1);
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
    expect(harness.recorder.stop.mock.invocationCallOrder[0]).toBeLessThan(
      harness.recorder.start.mock.invocationCallOrder[1] ?? 0,
    );
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('un micro qui s’ouvre après Pause est refermé aussitôt', async () => {
    const harness = setup();
    let opening: (value: 'recording') => void = () => undefined;
    harness.recorder.start.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          opening = resolve;
        }),
    );
    harness.store.getState().start();
    await jest.advanceTimersByTimeAsync(0);
    harness.store.getState().pause();

    opening('recording');
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.recorder.stop).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('paused');
  });

  it('Pause avant même que le micro ne soit demandé : il ne s’ouvre pas', async () => {
    const harness = setup();
    harness.store.getState().start();
    harness.store.getState().pause();
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.recorder.start).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('paused');
  });
});

describe('mains libres : confirmer une carte à la voix (#415)', () => {
  /** Murphy proposed the card `a1` and finished reading it: he waits for « oui » or « non ». */
  async function asked(harness: Harness, strict = false): Promise<void> {
    await open(harness);
    await say(harness, 'Ajoute le dentiste jeudi à dix heures trente.');
    await reply(harness, 'J’ajoute « Dentiste » jeudi à dix heures trente. Je confirme ?', [
      { id: 'a1', strict },
    ]);
    await spoken(harness);
  }

  it('la carte proposée attend « oui » ou « non »', async () => {
    const harness = setup();

    await asked(harness);

    expect(harness.store.getState()).toMatchObject({
      phase: 'listening',
      asking: [{ id: 'a1', strict: false }],
      cards: ['a1'],
    });
  });

  it('« oui » : confirme comme le bouton, l’air ravi, dit « C’est noté. », puis réécoute', async () => {
    const harness = setup();
    await asked(harness);

    await say(harness, 'Oui, vas-y.');

    expect(harness.deps.send).toHaveBeenCalledTimes(1);
    expect(harness.deps.decide).toHaveBeenCalledWith(['a1'], 'confirm');
    last(harness.decisions).resolve(DECIDED);
    await jest.advanceTimersByTimeAsync(0);

    expect(CARD_CONFIRMED).toBe('C’est noté.');
    expect(harness.deps.speak).toHaveBeenLastCalledWith(CARD_CONFIRMED);
    expect(harness.store.getState()).toMatchObject({
      phase: 'speaking',
      mood: 'ravi',
      said: CARD_CONFIRMED,
      asking: [],
      // La carte reste à l'écran, « Ajouté » : jusqu'au message suivant.
      cards: ['a1'],
    });

    await spoken(harness);
    expect(harness.store.getState()).toMatchObject({ phase: 'listening', mood: 'ecoute' });
  });

  it('« non » : annule comme le bouton, et le dit', async () => {
    const harness = setup();
    await asked(harness);

    await say(harness, 'Laisse tomber.');
    last(harness.decisions).resolve(DECIDED);
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.decide).toHaveBeenCalledWith(['a1'], 'cancel');
    expect(harness.deps.speak).toHaveBeenLastCalledWith(CARD_CANCELLED);
    expect(harness.store.getState().asking).toEqual([]);
  });

  it('incompris : demande une seule fois, perplexe, puis laisse la carte à l’écran', async () => {
    const harness = setup();
    await asked(harness);

    await say(harness, 'Peut-être.');

    expect(NOT_UNDERSTOOD).toBe('Je n’ai pas compris : oui ou non ?');
    expect(harness.deps.speak).toHaveBeenLastCalledWith(NOT_UNDERSTOOD);
    expect(harness.store.getState()).toMatchObject({ mood: 'perplexe', asking: [{ id: 'a1' }] });
    await spoken(harness);
    expect(harness.store.getState().phase).toBe('listening');

    await say(harness, 'Euh, attends.');

    expect(CARD_LEFT).toBe('Je laisse la carte à l’écran.');
    expect(harness.deps.speak).toHaveBeenLastCalledWith(CARD_LEFT);
    expect(harness.store.getState().asking).toEqual([]);
    await spoken(harness);
    expect(harness.deps.decide).not.toHaveBeenCalled();

    // La phrase suivante repart comme un message : la carte quitte l'écran.
    await say(harness, 'Et vendredi ?');
    expect(harness.deps.send).toHaveBeenLastCalledWith('Et vendredi ?', expect.any(Function));
    expect(harness.store.getState().cards).toEqual([]);
  });

  it('une nouvelle carte redonne droit à une relance', async () => {
    const harness = setup();
    await asked(harness);
    await say(harness, 'Peut-être.');
    await spoken(harness);
    await say(harness, 'Euh.');
    await spoken(harness);
    await say(harness, 'Ajoute plutôt vendredi.');
    await reply(harness, 'J’ajoute vendredi. Je confirme ?', [{ id: 'a2' }]);
    await spoken(harness);

    await say(harness, 'Hein ?');

    expect(harness.deps.speak).toHaveBeenLastCalledWith(NOT_UNDERSTOOD);
  });

  it('une carte décidée au toucher entre-temps : la phrase suivante part comme un message', async () => {
    const harness = setup();
    await asked(harness);
    harness.pending.delete('a1');

    await say(harness, 'Et vendredi ?');

    expect(harness.deps.decide).not.toHaveBeenCalled();
    expect(harness.deps.send).toHaveBeenLastCalledWith('Et vendredi ?', expect.any(Function));
  });

  it.each(['Oui.', 'Non.'])(
    'une carte décidée au toucher entre-temps : « %s » ne décide rien, ne part pas, ne dit rien',
    async (heard) => {
      const harness = setup();
      await asked(harness);
      harness.pending.delete('a1');

      await say(harness, heard);
      await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS);

      expect(harness.deps.decide).not.toHaveBeenCalled();
      expect(harness.deps.send).toHaveBeenCalledTimes(1);
      expect(harness.deps.speak).toHaveBeenCalledTimes(1);
      expect(harness.store.getState()).toMatchObject({
        phase: 'listening',
        mood: 'ecoute',
        notice: null,
        asking: [],
      });
      expect(harness.recorder.start).toHaveBeenCalledTimes(3);
    },
  );

  it('la carte décidée ailleurs pendant la décision à la voix : il ne dit rien de faux', async () => {
    const harness = setup();
    await asked(harness);
    await say(harness, 'Oui.');

    last(harness.decisions).resolve({ kind: 'elsewhere' });
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.speak).not.toHaveBeenLastCalledWith(CARD_CONFIRMED);
    expect(harness.deps.speak).toHaveBeenCalledTimes(1);
    expect(harness.store.getState()).toMatchObject({
      phase: 'listening',
      mood: 'ecoute',
      notice: null,
      asking: [],
    });
  });

  it('décidée au toucher juste avant la décision à la voix : rien n’est décidé de nouveau', async () => {
    const harness = setup();
    await asked(harness);
    // Le toucher arrive pendant la reconnaissance du « oui ».
    await speak(harness);
    harness.pending.delete('a1');
    last(harness.transcriptions).resolve('Oui.');
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.decide).not.toHaveBeenCalled();
    expect(harness.deps.speak).toHaveBeenCalledTimes(1);
  });

  it('une suppression ne se confirme que par un « oui » franc', async () => {
    const harness = setup();
    await asked(harness, true);

    await say(harness, 'Vas-y.');

    expect(harness.deps.decide).not.toHaveBeenCalled();
    expect(harness.deps.speak).toHaveBeenLastCalledWith(NOT_UNDERSTOOD);
    await spoken(harness);

    await say(harness, 'Oui.');
    expect(harness.deps.decide).toHaveBeenCalledWith(['a1'], 'confirm');
  });

  it('plusieurs cartes : un « oui » les confirme toutes', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Ajoute les deux séances.');
    await reply(harness, 'J’ajoute les deux séances. Je confirme ?', [{ id: 'a1' }, { id: 'a2' }]);
    await spoken(harness);

    await say(harness, 'Oui.');

    expect(harness.deps.decide).toHaveBeenCalledWith(['a1', 'a2'], 'confirm');
  });

  it('la confirmation échoue : le dit, l’air désolé, et réécoute', async () => {
    const harness = setup();
    await asked(harness);
    await say(harness, 'Oui.');

    last(harness.decisions).resolve({ kind: 'failed', notice: 'Google Agenda ne répond pas.' });
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.speak).toHaveBeenLastCalledWith('Google Agenda ne répond pas.');
    await spoken(harness);
    expect(harness.store.getState()).toMatchObject({
      phase: 'listening',
      mood: 'desole',
      notice: 'Google Agenda ne répond pas.',
      asking: [],
    });
  });
});

describe('mains libres : bruit et phrases fantômes (#415)', () => {
  it('une phrase fantôme de la reconnaissance : rien ne part, il réécoute', async () => {
    const harness = setup();
    await open(harness);

    await say(harness, 'Sous-titres réalisés par la communauté d’Amara.org');
    await spoken(harness);

    expect(harness.deps.send).not.toHaveBeenCalled();
    expect(harness.store.getState()).toMatchObject({ phase: 'listening', notice: NOTHING_HEARD });
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
  });

  it(`${String(IGNORED_BEFORE_PAUSE)} tours ignorés d’affilée : se met en pause, jusqu’à Reprendre`, async () => {
    const harness = setup();
    await open(harness);

    await say(harness, '');
    await spoken(harness);
    await say(harness, 'Merci d’avoir regardé !');
    await spoken(harness);
    expect(harness.store.getState().phase).toBe('listening');
    await say(harness, '   ');

    // Il le dit, puis se met en pause en l'expliquant (#515).
    expect(harness.deps.speak).toHaveBeenLastCalledWith(TOO_NOISY);
    await spoken(harness);
    expect(IGNORED_BEFORE_PAUSE).toBe(3);
    expect(harness.store.getState()).toMatchObject({ phase: 'paused', notice: TOO_NOISY });
    expect(harness.recorder.start).toHaveBeenCalledTimes(3);
    expect(harness.deps.send).not.toHaveBeenCalled();

    // Reprendre repart de zéro : un tour ignoré ne remet pas en pause.
    harness.store.getState().resume();
    await jest.advanceTimersByTimeAsync(0);
    await say(harness, '');
    await spoken(harness);
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('un vrai message remet le compte à zéro', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, '');
    await spoken(harness);
    await say(harness, '');
    await spoken(harness);
    await say(harness, 'Et demain ?');
    await reply(harness, 'Demain, jambes.');
    await spoken(harness);

    await say(harness, '');
    await spoken(harness);

    expect(harness.store.getState().phase).toBe('listening');
  });
});

describe('mains libres : une panne qui dure (#515)', () => {
  it(`la reconnaissance échoue ${String(IGNORED_BEFORE_PAUSE)} fois d’affilée : il le dit, puis se met en pause`, async () => {
    const harness = setup();
    await open(harness);

    for (let turn = 1; turn <= IGNORED_BEFORE_PAUSE; turn += 1) {
      await speak(harness);
      last(harness.transcriptions).reject(new TypeError('Network request failed'));
      await jest.advanceTimersByTimeAsync(0);
      if (turn < IGNORED_BEFORE_PAUSE) {
        expect(harness.deps.speak).toHaveBeenLastCalledWith(RECOGNITION_FAILED);
        await spoken(harness);
        expect(harness.store.getState().phase).toBe('listening');
      }
    }

    expect(harness.deps.speak).toHaveBeenLastCalledWith(KEEPS_FAILING);
    await spoken(harness);
    expect(harness.store.getState()).toMatchObject({ phase: 'paused', notice: KEEPS_FAILING });
    expect(harness.recorder.start).toHaveBeenCalledTimes(IGNORED_BEFORE_PAUSE);
  });

  it(`la réponse échoue ${String(IGNORED_BEFORE_PAUSE)} fois d’affilée : il le dit, puis se met en pause`, async () => {
    const harness = setup();
    await open(harness);

    for (let turn = 1; turn <= IGNORED_BEFORE_PAUSE; turn += 1) {
      await say(harness, 'Et demain ?');
      last(harness.replies).resolve({ kind: 'failed', notice: 'Murphy ne répond pas.' });
      await jest.advanceTimersByTimeAsync(0);
      if (turn < IGNORED_BEFORE_PAUSE) {
        expect(harness.deps.speak).toHaveBeenLastCalledWith('Murphy ne répond pas.');
        await spoken(harness);
      }
    }

    expect(harness.deps.speak).toHaveBeenLastCalledWith(KEEPS_FAILING);
    await spoken(harness);
    expect(harness.store.getState()).toMatchObject({ phase: 'paused', notice: KEEPS_FAILING });
  });

  it('une réponse réussie remet le compte des pannes à zéro, et Reprendre aussi', async () => {
    const harness = setup();
    await open(harness);
    for (let turn = 1; turn < IGNORED_BEFORE_PAUSE; turn += 1) {
      await say(harness, 'Et demain ?');
      last(harness.replies).resolve({ kind: 'failed', notice: 'Murphy ne répond pas.' });
      await jest.advanceTimersByTimeAsync(0);
      await spoken(harness);
    }
    await say(harness, 'Et demain ?');
    await reply(harness, 'Demain, jambes.');
    await spoken(harness);

    await say(harness, 'Et jeudi ?');
    last(harness.replies).resolve({ kind: 'failed', notice: 'Murphy ne répond pas.' });
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.speak).toHaveBeenLastCalledWith('Murphy ne répond pas.');
    await spoken(harness);
    expect(harness.store.getState().phase).toBe('listening');
  });
});

describe('mains libres : une autre demande pendant qu’une carte attend (#522)', () => {
  /** Murphy proposed the card `a1` and finished reading it: he waits for « oui » or « non ». */
  async function asked(harness: Harness, strict = false): Promise<void> {
    await open(harness);
    await say(harness, 'Ajoute le dentiste jeudi à dix heures.');
    await reply(harness, 'J’ajoute « Dentiste » jeudi à dix heures. Je confirme ?', [
      { id: 'a1', strict },
    ]);
    await spoken(harness);
  }

  it('une phrase qui n’est ni oui ni non part comme un message, sans rien décider', async () => {
    const harness = setup();
    await asked(harness);

    await say(harness, 'Non, mets-le plutôt à onze heures.');

    expect(harness.deps.decide).not.toHaveBeenCalled();
    expect(harness.deps.speak).not.toHaveBeenCalledWith(NOT_UNDERSTOOD);
    expect(harness.deps.send).toHaveBeenLastCalledWith(
      'Non, mets-le plutôt à onze heures.',
      expect.any(Function),
    );
    // La carte, toujours à décider, reste à l'écran pendant qu'il réfléchit.
    expect(harness.store.getState()).toMatchObject({
      phase: 'thinking',
      asking: [],
      cards: ['a1'],
    });

    await reply(harness, 'J’ajoute « Dentiste » jeudi à onze heures. Je confirme ?', [
      { id: 'a2' },
    ]);
    expect(harness.store.getState()).toMatchObject({
      asking: [{ id: 'a2', strict: false }],
      cards: ['a2'],
    });
  });

  it('une réponse sans nouvelle carte : la carte en attente reste affichée et redemandée', async () => {
    const harness = setup();
    await asked(harness);

    await say(harness, 'Attends, ajoute aussi du pain aux courses.');
    await reply(harness, 'C’est ajouté aux courses.');

    expect(harness.store.getState()).toMatchObject({
      asking: [{ id: 'a1', strict: false }],
      cards: ['a1'],
    });
    await spoken(harness);
    await say(harness, 'Oui.');
    expect(harness.deps.decide).toHaveBeenCalledWith(['a1'], 'confirm');
    expect(harness.deps.send).toHaveBeenCalledTimes(2);
  });

  it('une suppression redemandée reste stricte', async () => {
    const harness = setup();
    await asked(harness, true);

    await say(harness, 'Attends, ajoute aussi du pain aux courses.');
    await reply(harness, 'C’est ajouté aux courses.');

    expect(harness.store.getState().asking).toEqual([{ id: 'a1', strict: true }]);
  });

  it('une carte décidée au toucher pendant la réponse n’est pas redemandée', async () => {
    const harness = setup();
    await asked(harness);

    await say(harness, 'Attends, ajoute aussi du pain aux courses.');
    harness.pending.delete('a1');
    await reply(harness, 'C’est ajouté aux courses.');

    expect(harness.store.getState()).toMatchObject({ asking: [], cards: ['a1'] });
  });

  it('une suppression : une phrase qui commence par « oui » mais va plus loin ne confirme rien', async () => {
    const harness = setup();
    await asked(harness, true);

    await say(harness, 'Oui, supprime-la, et la suivante aussi.');

    expect(harness.deps.decide).not.toHaveBeenCalled();
    expect(harness.deps.send).toHaveBeenLastCalledWith(
      'Oui, supprime-la, et la suivante aussi.',
      expect.any(Function),
    );
  });

  it('une réponse courte incomprise : il redemande « oui ou non ? »', async () => {
    const harness = setup();
    await asked(harness);

    await say(harness, 'Euh, attends voir.');

    expect(harness.deps.send).toHaveBeenCalledTimes(1);
    expect(harness.deps.speak).toHaveBeenLastCalledWith(NOT_UNDERSTOOD);
  });
});

describe('mains libres : la suite de Murphy après une décision à la voix (#522)', () => {
  /** Murphy proposed the card `a1`; « oui » is said, and its decision starts a turn of Murphy. */
  async function confirmedWithTurn(harness: Harness): Promise<void> {
    await open(harness);
    await say(harness, 'Crée la page dans Notion.');
    await reply(harness, 'Je crée la page « Courses ». Je confirme ?', [{ id: 'a1' }]);
    await spoken(harness);
    harness.chain();
    await say(harness, 'Oui.');
    last(harness.decisions).resolve(DECIDED);
    await jest.advanceTimersByTimeAsync(0);
  }

  it('il dit « C’est noté. », puis lit le tour qui suit, et ses cartes attendent à leur tour', async () => {
    const harness = setup();
    await confirmedWithTurn(harness);

    expect(harness.deps.speak).toHaveBeenLastCalledWith(CARD_CONFIRMED);
    await spoken(harness);
    // Il attend la suite au lieu de réécouter.
    expect(harness.store.getState()).toMatchObject({ phase: 'thinking', mood: 'reflechit' });
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);

    last(harness.chains).resolve({
      kind: 'reply',
      text: 'La page est créée. J’ajoute aussi un rappel ? Je confirme ?',
      pending: [{ id: 'b1', strict: false }],
    });
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.speak).toHaveBeenLastCalledWith(
      'La page est créée. J’ajoute aussi un rappel ? Je confirme ?',
    );
    expect(harness.store.getState()).toMatchObject({
      phase: 'speaking',
      asking: [{ id: 'b1', strict: false }],
      cards: ['b1'],
    });
    await spoken(harness);
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('un toucher pendant le tour qui suit l’arrête, et il réécoute', async () => {
    const harness = setup();
    await confirmedWithTurn(harness);
    await spoken(harness);

    harness.store.getState().interrupt();
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.stopReply).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('listening');
    last(harness.chains).resolve({ kind: 'reply', text: 'La page est créée.', pending: [] });
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.deps.speak).toHaveBeenLastCalledWith(CARD_CONFIRMED);
  });

  it.each(['interrupt', 'pause'] as const)(
    '%s pendant « C’est noté. » arrête déjà le tour qui suit, avant même son flux',
    async (action) => {
      const harness = setup();
      await confirmedWithTurn(harness);

      harness.store.getState()[action]();

      expect(harness.deps.stopReply).toHaveBeenCalledTimes(1);
    },
  );

  it('la décision échoue mais Murphy enchaîne : il dit l’échec, puis lit le tour', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Crée la page dans Notion.');
    await reply(harness, 'Je crée la page. Je confirme ?', [{ id: 'a1' }]);
    await spoken(harness);
    harness.chain();
    await say(harness, 'Oui.');
    last(harness.decisions).resolve({ kind: 'failed', notice: 'Notion ne répond pas.' });
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.deps.speak).toHaveBeenLastCalledWith('Notion ne répond pas.');
    await spoken(harness);
    last(harness.chains).resolve({ kind: 'reply', text: 'Notion est injoignable.', pending: [] });
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.deps.speak).toHaveBeenLastCalledWith('Notion est injoignable.');
  });
});

describe('mains libres : pause automatique et Pause (#523)', () => {
  it('personne ne parle pendant 3 minutes : il le dit, et se met en pause', async () => {
    const harness = setup();
    await open(harness);

    await jest.advanceTimersByTimeAsync(IDLE_PAUSE_MS - 1_000);
    expect(harness.deps.speak).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('listening');

    await jest.advanceTimersByTimeAsync(2_000);
    expect(IDLE_PAUSED).toBe('Je me mets en pause.');
    expect(harness.deps.speak).toHaveBeenLastCalledWith(IDLE_PAUSED);
    expect(harness.store.getState().phase).toBe('speaking');
    const opened = harness.recorder.start.mock.calls.length;
    expect(harness.recorder.stop).toHaveBeenCalledTimes(opened);

    await spoken(harness);
    expect(harness.store.getState()).toMatchObject({ phase: 'paused', mood: 'content' });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(harness.recorder.start).toHaveBeenCalledTimes(opened);

    harness.store.getState().resume();
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('chaque échange remet le compte à zéro', async () => {
    const harness = setup();
    await open(harness);
    await jest.advanceTimersByTimeAsync(IDLE_PAUSE_MS - 10_000);
    await say(harness, 'Et demain ?');
    await reply(harness, '');

    await jest.advanceTimersByTimeAsync(IDLE_PAUSE_MS - 10_000);

    expect(harness.deps.speak).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('listening');
  });

  it('Pause pendant qu’il réfléchit arrête aussi sa réponse', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Et demain ?');

    harness.store.getState().pause();

    expect(harness.deps.stopReply).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().phase).toBe('paused');
    await reply(harness, 'Demain, jambes.');
    expect(harness.deps.speak).not.toHaveBeenCalled();
  });

  it('Pause pendant qu’il écoute : aucune réponse à arrêter', async () => {
    const harness = setup();
    await open(harness);

    harness.store.getState().pause();

    expect(harness.deps.stopReply).not.toHaveBeenCalled();
  });
});

describe('mains libres : une réponse longue, écrite dans la discussion (#523)', () => {
  const WRITTEN = [
    'Je l’ai écrite dans la discussion.',
    '**Far breton**',
    `- 250 g de farine\n- 4 œufs\n- 1 litre de lait\n${'- une étape de plus\n'.repeat(20)}`,
  ].join('\n\n');

  it('n’en lit que le premier paragraphe, prévu pour l’oral', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Oui, écris-la.');

    await reply(harness, WRITTEN);

    expect(WRITTEN.length).toBeGreaterThan(LONG_REPLY_CHARS);
    expect(harness.deps.speak).toHaveBeenLastCalledWith('Je l’ai écrite dans la discussion.');
  });

  it('coupée, sans dire où est la suite : il ajoute « La suite est écrite dans la discussion. »', () => {
    const long = `Voici la recette du far breton.\n\n${'- une étape\n'.repeat(60)}`;

    expect(LATER_IN_WRITING).toBe('La suite est écrite dans la discussion.');
    expect(spokenPart(long)).toBe(`Voici la recette du far breton. ${LATER_IN_WRITING}`);
  });

  it('une réponse qui commence par des lignes vides ne se lit jamais vide', () => {
    const long = `\n\n  \n${'Une phrase assez longue. '.repeat(30)}\n\nLa suite.`;

    expect(spokenPart(long)).toBe(
      `${'Une phrase assez longue. '.repeat(30).trim()} ${LATER_IN_WRITING}`,
    );
  });

  it('une réponse courte en plusieurs paragraphes se lit en entier', () => {
    expect(spokenPart('Demain, jambes.\n\nPense à boire.')).toBe(
      'Demain, jambes.\n\nPense à boire.',
    );
  });

  it('une réponse longue d’un seul paragraphe se lit en entier', () => {
    const text = 'Une phrase assez longue. '.repeat(30).trim();
    expect(spokenPart(text)).toBe(text);
  });
});

describe('mains libres : ce qui se lit d’une réponse qui arrive (#521)', () => {
  it('pendant le flux : les phrases finies, jamais la dernière, qui peut encore continuer', () => {
    expect(spokenSentences('Demain, pluie. Prends', false)).toEqual({
      sentences: ['Demain, pluie.'],
      complete: false,
    });
    expect(spokenSentences('Demain, pluie.', false).sentences).toEqual([]);
  });

  it('ne coupe ni après « M. », ni dans un nombre décimal, ni dans « 10 h 30 »', () => {
    expect(spokenSentences('M. Martin arrive à 10 h 30. Il', false).sentences).toEqual([
      'M. Martin arrive à 10 h 30.',
    ]);
    expect(spokenSentences('Il fait 10.', false).sentences).toEqual([]);
    expect(spokenSentences('Il fait 10.5 degrés. Demain', false).sentences).toEqual([
      'Il fait 10.5 degrés.',
    ]);
  });

  it('à la fin : tout, la dernière phrase comprise', () => {
    expect(spokenSentences('Demain, pluie. Prends un parapluie', true)).toEqual({
      sentences: ['Demain, pluie.', 'Prends un parapluie.'],
      complete: true,
    });
  });

  it('le premier paragraphe fini se lit ; la suite attend de savoir si la réponse est longue', () => {
    expect(spokenSentences('Demain, pluie.\n\nPense au', false)).toEqual({
      sentences: ['Demain, pluie.'],
      complete: false,
    });
    expect(spokenSentences('Demain, pluie.\n\nPense au parapluie.', true).sentences).toEqual([
      'Demain, pluie.',
      'Pense au parapluie.',
    ]);
  });

  it('une réponse longue : son premier paragraphe, puis « La suite est écrite dans la discussion. »', () => {
    const long = `Voici la recette du far breton.\n\n${'- une étape\n'.repeat(60)}`;

    expect(spokenSentences(long.slice(0, 300), false).complete).toBe(false);
    expect(spokenSentences(long, false)).toEqual({
      sentences: ['Voici la recette du far breton.', LATER_IN_WRITING],
      complete: true,
    });
    const written = `Je l’ai écrite dans la discussion.\n\n${'- une étape\n'.repeat(60)}`;
    expect(spokenSentences(written, false).sentences).toEqual([
      'Je l’ai écrite dans la discussion.',
    ]);
  });

  it.each([
    'Demain, pluie. Prends un parapluie.',
    'Un.\n\nDeux. Trois.',
    `Voici la recette.\n\n${'- une étape\n'.repeat(60)}`,
    'Une phrase assez longue. '.repeat(30),
  ])('à la fin, se lit comme spokenPart (%#)', (text) => {
    expect(spokenSentences(text, true).sentences).toEqual(speechSentences(spokenPart(text)));
  });
});

describe('mains libres : lire la réponse au fil du flux (#521)', () => {
  /** The voice of the reply under way: the sentences read so far, given to the loop. */
  function along(harness: Harness, said: string | null): void {
    const call = harness.deps.send.mock.calls.at(-1);
    if (call === undefined) throw new Error('Rien n’est envoyé.');
    call[1](said);
  }

  /** The reply ends, its reading under way: `reading` says when it is over. */
  async function ended(
    harness: Harness,
    text: string,
    pending: { id: string; strict?: boolean }[] = [],
  ): Promise<Deferred<SpeakOutcome>> {
    for (const card of pending) harness.pending.add(card.id);
    const reading = deferred<SpeakOutcome>();
    last(harness.replies).resolve({
      kind: 'reply',
      text,
      pending: pending.map((card) => ({ id: card.id, strict: card.strict ?? false })),
      reading: reading.promise,
    });
    await jest.advanceTimersByTimeAsync(0);
    return reading;
  }

  it('parle dès la première phrase, puis réécoute seulement après la dernière', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Quel temps demain à Brest ?');

    along(harness, 'Demain à Brest, pluie.');

    expect(harness.store.getState()).toMatchObject({
      phase: 'speaking',
      mood: 'parle',
      said: 'Demain à Brest, pluie.',
    });
    along(harness, 'Demain à Brest, pluie. Prends un parapluie.');
    expect(harness.store.getState().said).toBe('Demain à Brest, pluie. Prends un parapluie.');

    const reading = await ended(harness, 'Demain à Brest, pluie. Prends un parapluie.');
    // Déjà lue au fil du flux : rien n'est relu.
    expect(harness.deps.speak).not.toHaveBeenCalled();
    expect(harness.store.getState().phase).toBe('speaking');
    expect(harness.recorder.start).toHaveBeenCalledTimes(1);

    reading.resolve('done');
    await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    expect(harness.store.getState()).toMatchObject({ phase: 'listening', mood: 'ecoute' });
    expect(harness.recorder.start).toHaveBeenCalledTimes(2);
  });

  it('les cartes ne sont demandées qu’une fois la réponse finie', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Ajoute le dentiste jeudi.');
    along(harness, 'J’ajoute le dentiste jeudi.');

    expect(harness.store.getState().asking).toEqual([]);

    const reading = await ended(harness, 'J’ajoute le dentiste jeudi. Je confirme ?', [
      { id: 'a1' },
    ]);
    expect(harness.store.getState()).toMatchObject({ asking: [{ id: 'a1' }], cards: ['a1'] });
    reading.resolve('done');
    await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS);

    await say(harness, 'Oui.');
    expect(harness.deps.decide).toHaveBeenCalledWith(['a1'], 'confirm');
  });

  it.each(['interrupt', 'pause'] as const)(
    '%s pendant la lecture au fil du flux arrête la réponse et la lecture',
    async (action) => {
      const harness = setup();
      await open(harness);
      await say(harness, 'Quel temps demain ?');
      along(harness, 'Demain, pluie.');

      harness.store.getState()[action]();

      expect(harness.deps.stopReply).toHaveBeenCalledTimes(1);
      expect(harness.deps.stopSpeaking).toHaveBeenCalled();
      // Ce qui arrive ensuite de ce tour ne change plus rien.
      along(harness, 'Demain, pluie. Et du vent.');
      expect(harness.store.getState().said).toBe('Demain, pluie.');
      await ended(harness, 'Demain, pluie. Et du vent.');
      expect(harness.store.getState().phase).not.toBe('speaking');
    },
  );

  it('la réponse échoue en cours de route : finit de lire ce qui est parti, puis dit l’échec', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Quel temps demain ?');
    along(harness, 'Demain, pluie.');
    const reading = deferred<SpeakOutcome>();

    last(harness.replies).resolve({
      kind: 'failed',
      notice: 'La réponse a été coupée.',
      reading: reading.promise,
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.deps.speak).not.toHaveBeenCalled();

    reading.resolve('done');
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.deps.speak).toHaveBeenLastCalledWith('La réponse a été coupée.');
  });

  it('la voix lâche pendant que la réponse arrive encore : le dit tout de suite, une seule vibration', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Quel temps demain ?');
    along(harness, 'Demain, pluie.');

    along(harness, null);

    expect(harness.deps.buzz).toHaveBeenCalledTimes(1);
    expect(harness.store.getState()).toMatchObject({
      phase: 'thinking',
      mood: 'desole',
      notice: SPEECH_FAILED,
    });
    // La suite de la réponse ne fait plus « parler » un Murphy muet.
    along(harness, 'Demain, pluie. Et du vent.');
    expect(harness.store.getState().phase).toBe('thinking');

    const reading = await ended(harness, 'Demain, pluie. Et du vent.');
    reading.resolve('failed');
    await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    expect(harness.deps.buzz).toHaveBeenCalledTimes(1);
    expect(harness.store.getState()).toMatchObject({ phase: 'listening', notice: SPEECH_FAILED });

    // Le tour suivant parle de nouveau.
    await say(harness, 'Et après-demain ?');
    along(harness, 'Soleil.');
    expect(harness.store.getState()).toMatchObject({ phase: 'speaking', said: 'Soleil.' });
  });

  it('la voix échoue en cours de lecture : une vibration, le message, et il réécoute', async () => {
    const harness = setup();
    await open(harness);
    await say(harness, 'Quel temps demain ?');
    along(harness, 'Demain, pluie.');
    const reading = await ended(harness, 'Demain, pluie.');

    reading.resolve('failed');
    await jest.advanceTimersByTimeAsync(ECHO_GUARD_MS);

    expect(harness.deps.buzz).toHaveBeenCalledTimes(1);
    expect(harness.store.getState()).toMatchObject({ phase: 'listening', notice: SPEECH_FAILED });
  });
});
