import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useStore } from 'zustand';

import { voiceApi } from '../api';
import { transcriptionReady, useVoiceStore } from '../state/voice';
import { playMicChime } from './chime';
import { createCookingVoice, type CookingHeard, type CookingVoiceState } from './cookingVoice';
import { deleteRecording, readRecording } from './files';
import { speak, useSpeechStore } from './speech';
import { microphoneAllowed, useVoiceRecorder, type VoiceRecorder } from './useVoiceRecorder';

export interface CookingVoice {
  state: CookingVoiceState;
  /**
   * Starts the voice on `text` (the step): the microphone is asked for first when the recognition
   * is ready, so that the system's window never comes in the middle of a listening.
   */
  begin(text: string): Promise<void>;
}

/** What the screen answers to a phrase heard. */
type Hear = (text: string) => Promise<CookingHeard>;

/**
 * The voice of the cooking mode on the app: the voice of Murphy, the microphone of the screen
 * (given once the screen has one) and the recognition of the server; `setHear` gives the screen's
 * latest answer to a phrase.
 */
function createAppCookingVoice() {
  let microphone: VoiceRecorder | null = null;
  let answer: Hear = () => Promise.resolve({ kind: 'unknown' });
  const store = createCookingVoice({
    recorder: {
      start: (options) =>
        microphone === null ? Promise.reject(new Error('Aucun micro.')) : microphone.start(options),
      stop: () => microphone?.stop() ?? Promise.resolve(null),
      uri: () => microphone?.uri() ?? null,
      read: () => microphone?.read() ?? { durationMs: 0, level: 0 },
    },
    async transcribe(uri, signal) {
      const bytes = await readRecording(uri);
      return bytes.length === 0 ? '' : voiceApi.transcribe(bytes, signal);
    },
    discard: deleteRecording,
    speak,
    stopSpeaking: () => {
      useSpeechStore.getState().stop();
    },
    canListen: () => transcriptionReady(useVoiceStore.getState()),
    hear: (text) => answer(text),
    chime: playMicChime,
  });
  return {
    store,
    setMicrophone(next: VoiceRecorder) {
      microphone = next;
    },
    setHear(next: Hear) {
      answer = next;
    },
  };
}

/**
 * The voice of the cooking mode on the app (#588): the voice of Murphy (`speech.ts`), the
 * microphone of the screen, the recognition of the server, and `hear`, the screen's answer to a
 * phrase. It stops when the app goes to the background, and for good when the screen is left.
 */
export function useCookingVoice(hear: Hear): CookingVoice {
  const [session] = useState(createAppCookingVoice);
  const recorder = useVoiceRecorder({
    // Le système a coupé le micro (une erreur, le serveur média parti) : le mode s'arrête et le dit.
    onInterrupted: () => {
      session.store.getState().interrupted();
    },
  });

  useEffect(() => {
    session.setMicrophone(recorder);
  }, [session, recorder]);

  useEffect(() => {
    session.setHear(hear);
  });

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'background') session.store.getState().stop();
    });
    return () => {
      subscription.remove();
      session.store.getState().close();
    };
  }, [session]);

  const state = useStore(session.store);

  return {
    state,
    async begin(text) {
      if (transcriptionReady(useVoiceStore.getState())) {
        // Refusé : la voix lit quand même, et dit sous l'étape que le micro est refusé.
        await microphoneAllowed().catch(() => false);
      }
      session.store.getState().start(text);
    },
  };
}
