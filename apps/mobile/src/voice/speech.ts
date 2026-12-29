import { speechChunks } from '@murphy/shared';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { AppState } from 'react-native';
import { create } from 'zustand';

import { currentSettings } from '../api';
import { speechSource, type SpeechSource } from '../api/voice';

/**
 * How long the microphone stays shut once Murphy's voice ends or is cut, in the hands-free and
 * the cooking modes: the end of his voice, and its echo in the room, is not recorded, where it
 * could be heard as a « oui ». A first guess: à ajuster sur vrai téléphone.
 */
export const ECHO_GUARD_MS = 500;

/** How a reading aloud ended. */
export type SpeakOutcome = 'done' | 'stopped' | 'failed';

/** A reply the voice could not read: said under the field (#414). */
export const SPEECH_FAILED = 'Murphy ne peut pas lire cette réponse à voix haute pour l’instant.';

interface SpeechState {
  /** What is being read: the key the reading was asked with (a message), or `null`. */
  reading: string | null;
  /** Why the last reading stopped short, in French; `null` when there is nothing to say. */
  notice: string | null;
  /**
   * A piece is playing now: false before its sound starts and between two pieces, where the mouth
   * of Murphy closes (#415).
   */
  sounding: boolean;
  /**
   * Gives `listener` the volume of the sound played, from 0 to 1, as the players read it
   * (`audioSampleUpdate`), until the function returned is called. The players created while
   * someone listens ask for the samples of their sound; some cannot give them.
   */
  listenLevel: (listener: (level: number) => void) => () => void;
  /**
   * Reads `text` aloud, piece by piece (`speechChunks`), in `voice` or the one chosen on the
   * server. Stops any other reading first: one at a time in the app.
   */
  read: (key: string, text: string, voice?: string) => void;
  /**
   * Opens a reading under `key` whose pieces come later (`append`), as a reply streams (#521):
   * each plays as soon as it comes and the one before has ended. Stops any other reading first.
   */
  open: (key: string, voice?: string) => void;
  /** Adds pieces to the reading `key`, if it is still the one under way. */
  append: (key: string, pieces: readonly string[]) => void;
  /** No piece will come any more: the reading `key` ends once its last piece has played. */
  close: (key: string) => void;
  /** Stops the reading under way, if any, with the pieces still to come. */
  stop: () => void;
  clearNotice: () => void;
}

/** The part of React Native's `AppState` the reading listens to. */
interface AppStateSource {
  addEventListener(type: 'change', listener: (state: string) => void): unknown;
}

export interface SpeechDeps {
  /** Where the player reads a piece from (`GET /voice/speech`); throws without settings. */
  source(text: string, voice?: string): SpeechSource;
  /**
   * The app's state: in the background, the reading stops, with the next pieces it was
   * fetching. The store lives as long as the app, so it never stops listening.
   */
  appState?: AppStateSource;
}

/** The part of a player of `expo-audio` the reading uses. */
type Player = ReturnType<typeof createAudioPlayer>;

/** The quietest sound the mouth shows, in dBFS: below, it stays closed. */
const QUIET_DB = -40;
/** A sound this loud, in dBFS, opens the mouth wide. */
const LOUD_DB = -6;

/**
 * The volume of a sample of the sound played (its frames, from -1 to 1), from 0 (silence) to 1
 * (loud): its root mean square, in decibels, between `QUIET_DB` and `LOUD_DB`.
 */
export function soundLevel(frames: readonly number[]): number {
  if (frames.length === 0) return 0;
  const power = frames.reduce((sum, frame) => sum + frame * frame, 0) / frames.length;
  if (power === 0) return 0;
  const db = 10 * Math.log10(power);
  return Math.min(1, Math.max(0, (db - QUIET_DB) / (LOUD_DB - QUIET_DB)));
}

/** A piece of the reading: its player, whether it failed, and the end of its listening. */
interface Piece {
  player: Player;
  failed: boolean;
  unsubscribe: () => void;
}

/**
 * The voice of the app (#414): reads a reply aloud, one piece after the other. Each piece is a
 * player of `expo-audio` on `GET /voice/speech`, a WAV streamed while the server makes it; the next
 * piece is asked for as soon as the one before plays, so that the server makes it meanwhile.
 * One reading at a time; the hands-free mode will use it too (#415).
 */
export function createSpeechStore(deps: SpeechDeps) {
  const store = create<SpeechState>()((set, get) => {
    /** The reading under way; a new one, or a stop, makes the older one's events moot. */
    let session = 0;
    let current: Piece | null = null;
    let next: Piece | null = null;
    /** The pieces of the reading under way; more may come (`append`) until it is `closed`. */
    let pieces: string[] = [];
    let closed = true;
    /** The piece that plays, or is to play next once it comes. */
    let index = 0;
    let voice: string | undefined;
    /** Who listens to the volume of the sound played (`listenLevel`). */
    const levelListeners = new Set<(level: number) => void>();

    function drop(piece: Piece | null): void {
      if (piece === null) return;
      piece.unsubscribe();
      piece.player.remove();
    }

    function end(notice: string | null): void {
      session += 1;
      drop(current);
      drop(next);
      current = null;
      next = null;
      pieces = [];
      closed = true;
      set({ reading: null, notice, sounding: false });
    }

    /** Starts a reading under `key`: the others end first. */
    function begin(key: string, chosen: string | undefined): number {
      end(null);
      voice = chosen;
      index = 0;
      set({ reading: key });
      setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
      return session;
    }

    /** Plays the piece `index`, if it came; the reading ends after the last one once closed. */
    function play(own: number): void {
      if (index >= pieces.length) {
        current = null;
        if (closed) end(null);
        return;
      }
      const piece = next ?? load(own, index);
      next = null;
      current = piece;
      if (piece === null) return;
      if (piece.failed) {
        end(SPEECH_FAILED);
        return;
      }
      piece.player.play();
    }

    /** Asks for the piece after the one playing, if it came and is not asked for yet. */
    function prefetch(own: number): void {
      if (next === null && index + 1 < pieces.length) next = load(own, index + 1);
    }

    /** A player on piece `at`, listened to; `null` once the reading has failed. */
    function load(own: number, at: number) {
      const text = pieces[at] ?? '';
      let source: SpeechSource;
      try {
        source = deps.source(text, voice);
      } catch {
        end(SPEECH_FAILED);
        return null;
      }
      const player = createAudioPlayer(source);
      const piece: Piece = { player, failed: false, unsubscribe: () => undefined };
      // The volume, for the mouth of Murphy (#415): asked for only while someone listens, and
      // only of the piece playing.
      let samples: { remove: () => void } | null = null;
      if (levelListeners.size > 0 && player.isAudioSamplingSupported) {
        player.setAudioSamplingEnabled(true);
        samples = player.addListener('audioSampleUpdate', (sample) => {
          if (own !== session || current !== piece) return;
          const level = soundLevel(sample.channels[0]?.frames ?? []);
          for (const listener of [...levelListeners]) listener(level);
        });
      }
      const subscription = player.addListener('playbackStatusUpdate', (status) => {
        if (own !== session) return;
        if (status.error !== null) {
          piece.failed = true;
          if (current === piece) end(SPEECH_FAILED);
          return;
        }
        if (current !== piece) return;
        if (status.playing !== get().sounding) set({ sounding: status.playing });
        if (status.playing) prefetch(own);
        if (status.didJustFinish) {
          drop(piece);
          index = at + 1;
          play(own);
        }
      });
      piece.unsubscribe = () => {
        subscription.remove();
        samples?.remove();
      };
      return piece;
    }

    return {
      reading: null,
      notice: null,
      sounding: false,
      listenLevel(listener) {
        levelListeners.add(listener);
        return () => {
          levelListeners.delete(listener);
        };
      },
      read(key, text, chosen) {
        const chunks = speechChunks(text);
        if (chunks.length === 0) {
          end(SPEECH_FAILED);
          return;
        }
        const own = begin(key, chosen);
        pieces = chunks;
        play(own);
      },
      open(key, chosen) {
        begin(key, chosen);
        closed = false;
      },
      append(key, more) {
        if (get().reading !== key || closed || more.length === 0) return;
        const own = session;
        pieces = [...pieces, ...more];
        // Waiting for it: plays now; otherwise asked for ahead at once, one piece ahead at most,
        // whether the one before already sounds or not.
        if (current === null) play(own);
        else prefetch(own);
      },
      close(key) {
        if (get().reading !== key || closed) return;
        closed = true;
        if (current === null) end(null);
      },
      stop() {
        if (get().reading !== null) end(get().notice);
      },
      clearNotice() {
        set({ notice: null });
      },
    };
  });
  deps.appState?.addEventListener('change', (state) => {
    if (state === 'background') store.getState().stop();
  });
  return store;
}

/** The voice of the app, on its settings: the address of the server and the access code. */
export const useSpeechStore = createSpeechStore({
  source: (text, voice) => speechSource(currentSettings(), text, voice),
  appState: AppState,
});

/** How many readings the voice modes asked for (hands-free, cooking): each one has its own key. */
let readings = 0;

/** A new key for a reading of a voice mode. */
export function readingKey(): string {
  readings += 1;
  return `voice-${String(readings)}`;
}

/** Resolves once the reading `key` is over: read to its end, stopped, or failed. */
export function whenRead(key: string): Promise<SpeakOutcome> {
  const outcome = (state: { reading: string | null; notice: string | null }): SpeakOutcome =>
    state.notice !== null ? 'failed' : state.reading === null ? 'done' : 'stopped';
  if (useSpeechStore.getState().reading !== key) {
    return Promise.resolve(outcome(useSpeechStore.getState()));
  }
  return new Promise((resolve) => {
    const unsubscribe = useSpeechStore.subscribe((state) => {
      if (state.reading === key) return;
      unsubscribe();
      resolve(outcome(state));
    });
  });
}

/**
 * Reads `text` aloud with the voice of the app, and resolves at its end: the hands-free mode
 * (#415) and the cooking mode (#588) speak this way.
 */
export function speak(text: string): Promise<SpeakOutcome> {
  const key = readingKey();
  useSpeechStore.getState().read(key, text);
  return whenRead(key);
}
