import { Vibration } from 'react-native';
import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { announcePolitely } from './announcePolitely';
import { formatRest } from '../format/trainingSession';
import { cancelTrainingWorkRing, scheduleTrainingWorkRing } from '../reminders/app';

/**
 * The timer of a session (#406, #407), shown in a band fixed at the bottom of the session's screen
 * and of the sheet of an exercise opened from it: the rest after a set, or a set done in time
 * (« Lancer 45 s »), after a countdown of 3 seconds. Kept out of the screens so that both show the
 * same one; one at a time. Everything is counted on the phone's clock: a screen asleep for a
 * moment finds the right time again at the next beat.
 */

/** A set done in time: which one, its exercise's name, and how long it is planned. */
export interface TimedSet {
  /** The row of the exercise in the session. */
  rowId: string;
  setNumber: number;
  name: string;
  seconds: number;
}

type SessionTimer =
  | { kind: 'rest'; sessionId: string; until: number; remaining: number }
  | { kind: 'countdown'; sessionId: string; set: TimedSet; until: number; remaining: number }
  | {
      kind: 'work';
      sessionId: string;
      set: TimedSet;
      startedAt: number;
      until: number;
      remaining: number;
    };

export interface SessionTimerState {
  timer: SessionTimer | null;
  /** Starts the rest after a set; a set being timed keeps the band. */
  startRest: (sessionId: string, seconds: number) => void;
  /**
   * Times a set: 3-2-1, then its seconds. At the end, or stopped before it, `onEnd` gets the
   * seconds held, rounded to the second; a stop before the first second notes nothing. A set
   * being timed keeps the band: it is never dropped without being noted.
   */
  startWork: (sessionId: string, set: TimedSet, onEnd: (heldSeconds: number) => void) => void;
  /** « Passer » the rest, « Annuler » the countdown, « Arrêter » the set timed. */
  stop: () => void;
  /** The session left: its timer goes, nothing noted. */
  clear: (sessionId: string) => void;
  /**
   * Removes the ring of a set timed left by a launch killed during it, unless a set is being
   * timed now: a timer alive schedules its own.
   */
  dropStaleRing: () => void;
}

export interface SessionTimerDeps {
  /** Said to screen readers, after what is being said. */
  announce(text: string): void;
  /** A short vibration at the end of a set timed. */
  vibrate(): void;
  /** The short sound at the end of a set timed, scheduled at its start: it rings asleep too. */
  ringAt(set: TimedSet, at: number): void;
  cancelRing(): void;
}

/** The countdown before a set timed. */
const COUNTDOWN_SECONDS = 3;

/** How long the phone vibrates at the end of a set timed. */
const VIBRATION_MS = 400;

function secondsLeft(until: number, now: number): number {
  return Math.ceil((until - now) / 1000);
}

export function createSessionTimerStore(
  deps: SessionTimerDeps,
): UseBoundStore<StoreApi<SessionTimerState>> {
  let beat: ReturnType<typeof setInterval> | null = null;
  let onEnd: ((heldSeconds: number) => void) | null = null;

  return create<SessionTimerState>()((set, get) => {
    function stopBeat(): void {
      if (beat !== null) clearInterval(beat);
      beat = null;
    }

    /** The beat of the clock, each second from the start: the time shown stays on the second. */
    function startBeat(): void {
      stopBeat();
      beat = setInterval(tick, 1000);
    }

    /** The timer gone: the band too. */
    function end(): void {
      stopBeat();
      onEnd = null;
      set({ timer: null });
    }

    function tick(): void {
      const timer = get().timer;
      if (timer === null) {
        stopBeat();
        return;
      }
      const now = Date.now();
      const left = secondsLeft(timer.until, now);
      if (left > 0) {
        if (left !== timer.remaining) set({ timer: { ...timer, remaining: left } });
        return;
      }
      if (timer.kind === 'rest') {
        end();
        deps.announce('Repos fini.');
        return;
      }
      if (timer.kind === 'countdown') {
        const { sessionId, set: timed } = timer;
        // From the end of the countdown, not from this beat: a late beat loses no second.
        const until = timer.until + timed.seconds * 1000;
        set({
          timer: {
            kind: 'work',
            sessionId,
            set: timed,
            startedAt: timer.until,
            until,
            remaining: secondsLeft(until, now),
          },
        });
        deps.ringAt(timed, until);
        deps.announce(`C’est parti : ${formatRest(timed.seconds)}.`);
        // Asleep through the whole set: it ends at once.
        if (until <= now) tick();
        return;
      }
      const done = onEnd;
      end();
      deps.vibrate();
      done?.(timer.set.seconds);
    }

    return {
      timer: null,
      startRest(sessionId, seconds) {
        if (seconds <= 0) return;
        const kind = get().timer?.kind;
        if (kind === 'countdown' || kind === 'work') return;
        set({
          timer: {
            kind: 'rest',
            sessionId,
            until: Date.now() + seconds * 1000,
            remaining: seconds,
          },
        });
        startBeat();
        deps.announce(`Repos : ${formatRest(seconds)}.`);
      },
      startWork(sessionId, timed, whenDone) {
        if (get().timer?.kind === 'work') return;
        onEnd = whenDone;
        set({
          timer: {
            kind: 'countdown',
            sessionId,
            set: timed,
            until: Date.now() + COUNTDOWN_SECONDS * 1000,
            remaining: COUNTDOWN_SECONDS,
          },
        });
        startBeat();
        // Said once, not each second: the start of the set is said in its turn.
        deps.announce(`Décompte : ${String(COUNTDOWN_SECONDS)}.`);
      },
      stop() {
        const timer = get().timer;
        if (timer === null) return;
        const done = onEnd;
        end();
        if (timer.kind !== 'work') return;
        deps.cancelRing();
        const held = Math.min(timer.set.seconds, Math.round((Date.now() - timer.startedAt) / 1000));
        if (held >= 1) done?.(held);
      },
      clear(sessionId) {
        const timer = get().timer;
        if (timer?.sessionId !== sessionId) return;
        end();
        if (timer.kind === 'work') deps.cancelRing();
      },
      dropStaleRing() {
        if (get().timer?.kind !== 'work') deps.cancelRing();
      },
    };
  });
}

/** The app's timer of the sessions. */
export const useSessionTimer = createSessionTimerStore({
  announce: announcePolitely,
  vibrate: () => {
    Vibration.vibrate(VIBRATION_MS);
  },
  ringAt: (timed, at) => {
    void scheduleTrainingWorkRing(timed, at);
  },
  cancelRing: () => {
    void cancelTrainingWorkRing();
  },
});

/** Whether the band of a session's timer shows: the session's own timer runs. */
export function useSessionTimerShown(sessionId: string | undefined): boolean {
  return useSessionTimer(
    (state) => sessionId !== undefined && state.timer?.sessionId === sessionId,
  );
}
