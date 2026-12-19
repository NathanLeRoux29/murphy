import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { voiceApi } from '../api';
import { failureOf } from '../api/errors';
import { deleteRecording, readRecording } from './files';
import { MIC_DENIED, NOTHING_HEARD, RECOGNITION_FAILED } from './notices';
import { MAX_DICTATION_MS } from './recording';
import { useVoiceRecorder, type VoiceRecorder } from './useVoiceRecorder';

/**
 * Where a dictation is: nothing under way, the microphone being asked for, recording, or the
 * recognition writing what was said.
 */
type DictationPhase = 'idle' | 'starting' | 'recording' | 'transcribing';

export interface Dictation {
  phase: DictationPhase;
  /** Why the last dictation gave no text, in French; `null` when there is nothing to say. */
  notice: string | null;
  /** The microphone, for the bar that shows its level. */
  recorder: VoiceRecorder;
  /** Asks for the microphone and records, until `finish` or `cancel`, 2 minutes at most. */
  start: () => void;
  /** Stops recording and sends the sound to the recognition: its text goes to `onHeard`. */
  finish: () => void;
  /** Gives up: the recording, or the recognition under way, ends without text. */
  cancel: () => void;
  clearNotice: () => void;
}

/**
 * A sound the server refused (unreadable, too long, too heavy: a 4xx) is told in its own French
 * words; anything else means the recognition does not answer.
 */
function noticeOf(error: unknown): string {
  const failure = failureOf(error);
  if (failure.kind === 'server' && failure.status < 500 && failure.message.trim() !== '') {
    return failure.message;
  }
  return RECOGNITION_FAILED;
}

/** What a dictation under way holds, outside the renders. */
interface Session {
  phase: DictationPhase;
  timer: ReturnType<typeof setTimeout> | null;
  controller: AbortController | null;
  mounted: boolean;
}

/**
 * The dictation of the input bar (#413): records the microphone (no cut on silence), sends the
 * sound to `POST /voice/transcriptions` and gives the text heard to `onHeard`. The sound is never
 * kept: its file is deleted once heard, given up, or left.
 *
 * `active` is false while the screen is out of sight (Réglages over it, the drawer elsewhere):
 * the dictation is then given up, so that no text lands in a hidden conversation. The app sent to
 * the background, or the recording stopped by the system, ends it instead: what was said before
 * is kept, and its text waits in the field.
 */
export function useDictation(onHeard: (text: string) => void, active = true): Dictation {
  const recorder = useVoiceRecorder({
    onInterrupted: () => {
      finish();
    },
  });
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [notice, setNotice] = useState<string | null>(null);
  const session = useRef<Session>({ phase: 'idle', timer: null, controller: null, mounted: true });
  const heard = useRef(onHeard);

  useEffect(() => {
    heard.current = onHeard;
  }, [onHeard]);

  function enter(next: DictationPhase): void {
    session.current.phase = next;
    if (session.current.mounted) setPhase(next);
  }

  function clearTimer(): void {
    if (session.current.timer !== null) clearTimeout(session.current.timer);
    session.current.timer = null;
  }

  /** Stops the microphone and deletes its file, without waiting for the text. */
  function discard(): void {
    const file = recorder.uri();
    recorder
      .stop()
      .catch(() => undefined)
      .finally(() => {
        if (file !== null) deleteRecording(file);
      });
  }

  async function transcribe(): Promise<void> {
    const controller = new AbortController();
    session.current.controller = controller;
    const file = recorder.uri();
    try {
      const uri = await recorder.stop();
      if (uri === null) throw new Error('Aucun enregistrement.');
      const bytes = await readRecording(uri);
      // No byte recorded: nothing was heard, no need to ask the server.
      const text = bytes.length === 0 ? '' : await voiceApi.transcribe(bytes, controller.signal);
      if (controller.signal.aborted) return;
      if (text.trim() === '') setNotice(NOTHING_HEARD);
      else heard.current(text);
    } catch (error) {
      if (!controller.signal.aborted && session.current.mounted) setNotice(noticeOf(error));
    } finally {
      if (file !== null) deleteRecording(file);
      if (session.current.controller === controller) {
        session.current.controller = null;
        enter('idle');
      }
    }
  }

  function finish(): void {
    if (session.current.phase !== 'recording') return;
    clearTimer();
    enter('transcribing');
    void transcribe();
  }

  function start(): void {
    if (session.current.phase !== 'idle') return;
    setNotice(null);
    enter('starting');
    recorder.start().then(
      (result) => {
        if (session.current.phase !== 'starting') {
          // Left, or given up, while the microphone was asked for.
          if (result === 'recording') discard();
          return;
        }
        if (result === 'denied') {
          setNotice(MIC_DENIED);
          enter('idle');
          return;
        }
        enter('recording');
        session.current.timer = setTimeout(finish, MAX_DICTATION_MS);
      },
      () => {
        if (session.current.phase !== 'starting') return;
        if (session.current.mounted) setNotice(RECOGNITION_FAILED);
        enter('idle');
      },
    );
  }

  function cancel(): void {
    const current = session.current.phase;
    clearTimer();
    if (current === 'recording') discard();
    if (current === 'transcribing') {
      session.current.controller?.abort();
      session.current.controller = null;
      // The sound is gone at once, without waiting for the request to end.
      const file = recorder.uri();
      if (file !== null) deleteRecording(file);
    }
    enter('idle');
  }

  // The screen out of sight: the dictation is given up.
  const latest = useRef({ finish, cancel });
  useEffect(() => {
    latest.current = { finish, cancel };
  });
  useEffect(() => {
    if (!active) latest.current.cancel();
  }, [active]);

  // The app in the background (another app, a call): the microphone would only hear silence and
  // the 2-minute timer would stand still. The dictation ends, and keeps what was said. Listened
  // to only while recording.
  const recording = phase === 'recording';
  useEffect(() => {
    if (!recording) return undefined;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') latest.current.finish();
    });
    return () => {
      subscription.remove();
    };
  }, [recording]);

  // Left during a dictation: the microphone stops, the recognition is dropped, the file deleted.
  useEffect(() => {
    const current = session.current;
    current.mounted = true;
    return () => {
      current.mounted = false;
      cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, at the screen's end
  }, []);

  return {
    phase,
    notice,
    recorder,
    start,
    finish,
    cancel,
    clearNotice: () => {
      setNotice(null);
    },
  };
}
