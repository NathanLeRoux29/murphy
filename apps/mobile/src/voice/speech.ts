import { speechChunks } from '@murphy/shared';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { AppState } from 'react-native';
import { create } from 'zustand';

import { currentSettings } from '../api';
import { speechSource, type SpeechSource } from '../api/voice';

/** A reply the voice could not read: said under the field (#414). */
export const SPEECH_FAILED = 'Murphy ne peut pas lire cette réponse à voix haute pour l’instant.';

interface SpeechState {
  /** What is being read: the key the reading was asked with (a message), or `null`. */
  reading: string | null;
  /** Why the last reading stopped short, in French; `null` when there is nothing to say. */
  notice: string | null;
  /**
   * Reads `text` aloud, piece by piece (`speechChunks`), in `voice` or the one chosen on the
   * server. Stops any other reading first: one at a time in the app.
   */
  read: (key: string, text: string, voice?: string) => void;
  /** Stops the reading under way, if any. */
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
      set({ reading: null, notice });
    }

    function play(own: number, pieces: readonly string[], index: number, voice?: string): void {
      const piece = next ?? open(own, pieces, index, voice);
      next = null;
      current = piece;
      if (piece === null) return;
      if (piece.failed) {
        end(SPEECH_FAILED);
        return;
      }
      piece.player.play();
    }

    /** A player on piece `index`, listened to; `null` once the reading has failed. */
    function open(own: number, pieces: readonly string[], index: number, voice?: string) {
      const text = pieces[index] ?? '';
      let source: SpeechSource;
      try {
        source = deps.source(text, voice);
      } catch {
        end(SPEECH_FAILED);
        return null;
      }
      const player = createAudioPlayer(source);
      const piece: Piece = { player, failed: false, unsubscribe: () => undefined };
      const subscription = player.addListener('playbackStatusUpdate', (status) => {
        if (own !== session) return;
        if (status.error !== null) {
          piece.failed = true;
          if (current === piece) end(SPEECH_FAILED);
          return;
        }
        if (current !== piece) return;
        if (status.playing && next === null && index + 1 < pieces.length) {
          next = open(own, pieces, index + 1, voice);
        }
        if (status.didJustFinish) {
          drop(piece);
          if (index + 1 < pieces.length) play(own, pieces, index + 1, voice);
          else end(null);
        }
      });
      piece.unsubscribe = () => {
        subscription.remove();
      };
      return piece;
    }

    return {
      reading: null,
      notice: null,
      read(key, text, voice) {
        end(null);
        const pieces = speechChunks(text);
        if (pieces.length === 0) {
          set({ notice: SPEECH_FAILED });
          return;
        }
        const own = session;
        set({ reading: key });
        setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(
          () => undefined,
        );
        play(own, pieces, 0, voice);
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
