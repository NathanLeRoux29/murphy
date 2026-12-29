import { createStore } from 'zustand/vanilla';

import { COOKING_NOT_UNDERSTOOD } from '../format/cooking';
import { isPhantom } from './answers';
import { MIC_DENIED, RECOGNITION_FAILED, recognitionNotice } from './notices';
import { MAX_DICTATION_MS } from './recording';
import { createSilenceDetector } from './silence';
import { ECHO_GUARD_MS, SPEECH_FAILED, type SpeakOutcome } from './speech';
import { LEVEL_POLL_MS, type VoiceRecorder } from './useVoiceRecorder';

/** How long the cooking mode listens to nobody before it stops listening (design: 2 minutes). */
export const COOKING_QUIET_MS = 2 * 60_000;

/** How many phrases not understood in a row stop the listening (design: 2). */
const MISUNDERSTOOD_BEFORE_STOP = 2;

/** Said under the step once the listening stopped by itself: the speaker starts it again. */
export const LISTENING_STOPPED = 'J’arrête d’écouter. Touche le haut-parleur pour reprendre.';

/** Said under the step when the system cut the microphone while it listened. */
export const MICROPHONE_CUT = 'Le micro s’est coupé. Touche le haut-parleur pour reprendre.';

/**
 * What a phrase heard does on the screen of the cooking mode: something to say, a step the screen
 * went to (and reads itself, with `read`), the voice to stop, or nothing understood.
 */
export type CookingHeard =
  { kind: 'say'; text: string } | { kind: 'moved' } | { kind: 'stop' } | { kind: 'unknown' };

/**
 * Where the voice of the cooking mode stands: off, reading, opening the microphone, listening,
 * having what was said written, or on without listening (`idle`: no recognition, a microphone
 * refused or a recognition failed — the next step is read all the same).
 */
type CookingVoicePhase = 'off' | 'speaking' | 'opening' | 'listening' | 'thinking' | 'idle';

export interface CookingVoiceDeps {
  /** The microphone of the screen. */
  recorder: Pick<VoiceRecorder, 'start' | 'stop' | 'uri' | 'read'>;
  /** The text heard in a recording; `signal` gives it up. */
  transcribe(uri: string, signal: AbortSignal): Promise<string>;
  /** Deletes a recording: the sound is never kept. */
  discard(uri: string): void;
  /** Reads `text` aloud, and waits for its end. */
  speak(text: string): Promise<SpeakOutcome>;
  stopSpeaking(): void;
  /** Whether the recognition is ready: without it, the voice reads only. */
  canListen(): boolean;
  /** What a phrase heard does on the screen (`cookingReply`). */
  hear(text: string): Promise<CookingHeard>;
  /** A short sound as the microphone opens, which resolves once it ended. */
  chime?(): Promise<void>;
  /** The time, in ms; `Date.now` by default. */
  now?: () => number;
}

export interface CookingVoiceState {
  phase: CookingVoicePhase;
  /** What the owner said last, as heard. */
  heard: string | null;
  /** What Murphy answered last to a phrase heard; `null` while he reads a step. */
  said: string | null;
  /** Why the voice stopped, or does not listen, in French. */
  notice: string | null;
  /** The last phrase not understood, for « Demander à Murphy »; `null` once a command is. */
  misunderstood: string | null;
  /** Starts the voice: reads `text` (the step), then listens. */
  start(text: string): void;
  /** Reads `text` in place of what goes on, then listens: a step changed. Nothing when off. */
  read(text: string): void;
  /** Stops reading and listening (« stop », the speaker, the app in the background). */
  stop(): void;
  /**
   * The system ended the recording by itself (an error, the media server gone): the voice stops
   * and says so, rather than stay deaf until the next silence gives up.
   */
  interrupted(): void;
  /** Leaves the cooking mode: everything stops for good. */
  close(): void;
}

/**
 * The voice of the cooking mode (#588, design « À voix haute »): reads a step, then listens with
 * the recorder and the detection of silence of the hands-free mode, has what was said written by
 * the recognition, and lets the screen decide (`hear`). The commands are understood on the phone,
 * never sent to Murphy. The listening stops after `MISUNDERSTOOD_BEFORE_STOP` phrases not
 * understood in a row, or `COOKING_QUIET_MS` without speech.
 */
export function createCookingVoice(deps: CookingVoiceDeps) {
  const now = deps.now ?? (() => Date.now());

  return createStore<CookingVoiceState>()((set, get) => {
    /** Bumped by each stop of what goes on: the answers of an older turn are ignored. */
    let turn = 0;
    let poll: ReturnType<typeof setInterval> | null = null;
    let recognition: AbortController | null = null;
    let recording = false;
    let closed = false;
    /** The phrases not understood in a row. */
    let misunderstood = 0;
    /** When the voice last listened afresh: nobody spoke since. */
    let quietSince = 0;
    /** What the microphone does, one thing after the other, as in the hands-free mode. */
    let microphone: Promise<unknown> = Promise.resolve();

    function onMicrophone<T>(task: () => Promise<T>): Promise<T> {
      const next = microphone.then(task, task);
      microphone = next.catch(() => undefined);
      return next;
    }

    async function stopAndDiscard(): Promise<void> {
      const file = deps.recorder.uri();
      try {
        await deps.recorder.stop();
      } catch {
        // Already stopped: its file goes all the same.
      } finally {
        if (file !== null) deps.discard(file);
      }
    }

    /** Stops what goes on: its answers are ignored, the microphone and its file are gone. */
    function halt(): void {
      turn += 1;
      if (poll !== null) clearInterval(poll);
      poll = null;
      recognition?.abort();
      recognition = null;
      if (recording) {
        recording = false;
        void onMicrophone(stopAndDiscard);
      }
      deps.stopSpeaking();
    }

    function off(notice: string | null): void {
      halt();
      set({ phase: 'off', notice });
    }

    /**
     * Reads `text` (`answer`: the answer to a phrase heard, shown under the step; otherwise a step),
     * then listens, or waits for the next reading without a recognition.
     */
    async function say(text: string, answer = false): Promise<void> {
      halt();
      const own = turn;
      set({ phase: 'speaking', said: answer ? text : null, notice: null });
      const outcome = await deps.speak(text);
      if (own !== turn) return;
      if (outcome === 'failed') {
        off(SPEECH_FAILED);
        return;
      }
      if (deps.canListen()) listen();
      else set({ phase: 'idle' });
    }

    /**
     * Opens the microphone once the echo of the voice died away, and listens until the end of
     * what is said. `stillQuiet`: the recording starts afresh after a long silence, which goes on
     * counting.
     */
    function listen(stillQuiet = false): void {
      if (closed) return;
      halt();
      if (!stillQuiet) quietSince = now();
      const own = turn;
      set({ phase: 'opening' });
      onMicrophone(async () => {
        const chime = stillQuiet ? undefined : deps.chime?.();
        if (!stillQuiet) await new Promise((resolve) => setTimeout(resolve, ECHO_GUARD_MS));
        await chime?.catch(() => undefined);
        if (own !== turn) return 'stale';
        const result = await deps.recorder.start({ ask: false });
        if (own !== turn && result === 'recording') await stopAndDiscard();
        return result;
      }).then(
        (result) => {
          if (own !== turn) return;
          if (result === 'denied') {
            set({ phase: 'idle', notice: MIC_DENIED });
            return;
          }
          recording = true;
          set({ phase: 'listening' });
          const detector = createSilenceDetector();
          poll = setInterval(() => {
            const { level, durationMs } = deps.recorder.read();
            const state = detector.feed(level, now());
            const silent = state === 'waiting' || state === 'nothing';
            if (silent && now() - quietSince >= COOKING_QUIET_MS) off(LISTENING_STOPPED);
            else if (state === 'nothing') listen(true);
            else if (state === 'ended' || durationMs >= MAX_DICTATION_MS) void hear(own);
          }, LEVEL_POLL_MS);
        },
        () => {
          if (own === turn) set({ phase: 'idle', notice: RECOGNITION_FAILED });
        },
      );
    }

    /** What was said is over: the recognition writes it, then the screen decides. */
    async function hear(own: number): Promise<void> {
      if (poll !== null) clearInterval(poll);
      poll = null;
      recording = false;
      set({ phase: 'thinking' });
      const controller = new AbortController();
      recognition = controller;
      const file = deps.recorder.uri();
      let text: string;
      try {
        const uri = await onMicrophone(() => deps.recorder.stop());
        text = uri === null || own !== turn ? '' : await deps.transcribe(uri, controller.signal);
      } catch (error) {
        if (own === turn) set({ phase: 'idle', notice: recognitionNotice(error) });
        return;
      } finally {
        if (file !== null) deps.discard(file);
        if (recognition === controller) recognition = null;
      }
      if (own !== turn) return;
      if (isPhantom(text)) {
        listen(true);
        return;
      }
      set({ heard: text });
      const reply = await deps.hear(text);
      if (own !== turn) return;
      if (reply.kind === 'unknown') {
        misunderstood += 1;
        set({ misunderstood: text });
        if (misunderstood < MISUNDERSTOOD_BEFORE_STOP) {
          await say(COOKING_NOT_UNDERSTOOD, true);
          return;
        }
        halt();
        const last = turn;
        set({ phase: 'speaking', said: COOKING_NOT_UNDERSTOOD });
        await deps.speak(COOKING_NOT_UNDERSTOOD);
        if (last === turn) off(LISTENING_STOPPED);
        return;
      }
      misunderstood = 0;
      set({ misunderstood: null });
      if (reply.kind === 'stop') off(null);
      else if (reply.kind === 'say') await say(reply.text, true);
      else listen();
    }

    return {
      phase: 'off',
      heard: null,
      said: null,
      notice: null,
      misunderstood: null,
      start(text) {
        closed = false;
        misunderstood = 0;
        set({ heard: null, said: null, notice: null, misunderstood: null });
        void say(text);
      },
      read(text) {
        if (closed || get().phase === 'off') return;
        misunderstood = 0;
        void say(text);
      },
      stop() {
        off(null);
      },
      interrupted() {
        if (recording) off(MICROPHONE_CUT);
      },
      close() {
        closed = true;
        off(null);
      },
    };
  });
}
