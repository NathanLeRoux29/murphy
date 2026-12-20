import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  type RecordingOptions,
} from 'expo-audio';
import { useEffect, useMemo, useRef, useState } from 'react';

import { DICTATION_RECORDING, levelOf } from './recording';

/** How a start ended: recording, or the microphone refused. */
type RecorderStart = 'recording' | 'denied';

/** What the microphone hears now: the time recorded and the level, from 0 to 1. */
interface RecorderReading {
  durationMs: number;
  level: number;
}

/**
 * Whether the microphone is allowed, asked for only when it is not yet: on Android, each request
 * opens the system's window, even for a permission already given, and the app goes to the
 * background while it shows (the hands-free mode would pause at each turn). `ask: false` never
 * asks: only whether it is allowed.
 */
export async function microphoneAllowed({ ask = true } = {}): Promise<boolean> {
  const current = await getRecordingPermissionsAsync();
  if (current.granted || !ask) return current.granted;
  return (await requestRecordingPermissionsAsync()).granted;
}

/**
 * The microphone of a screen (#413), on `expo-audio`: the dictation and the hands-free mode
 * (#415) use it. One recording at a time.
 */
export interface VoiceRecorder {
  /**
   * Asks for the microphone when it is not allowed yet (`ask: false`: never), then records.
   * `denied` when it is refused; rejects when the recorder does not start (the normal audio mode
   * is then back).
   */
  start(options?: { ask?: boolean }): Promise<RecorderStart>;
  /** Stops the recording and gives its file, or `null` when nothing was recording. */
  stop(): Promise<string | null>;
  /** The file of the recording under way or just stopped, known once it started. */
  uri(): string | null;
  /** The time recorded and the level heard, now. */
  read(): RecorderReading;
}

/** Back to the audio mode of the app: playing, not recording. Best effort. */
function leaveRecordingMode(): Promise<void> {
  return setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
}

interface VoiceRecorderOptions {
  /** The recording's settings: the dictation's by default. */
  options?: RecordingOptions;
  /**
   * The system ended the recording by itself (a recorder error, the media server gone, a file
   * too big): `stop` then only gives the file.
   */
  onInterrupted?: () => void;
}

export function useVoiceRecorder({
  options = DICTATION_RECORDING,
  onInterrupted,
}: VoiceRecorderOptions = {}): VoiceRecorder {
  const recording = useRef(false);
  /** The system stopped the recording under way: there is no microphone left to stop. */
  const ended = useRef(false);
  const file = useRef<string | null>(null);
  const interrupted = useRef(onInterrupted);
  // `expo-audio` keeps the first listener it is given: it reads the latest callback here.
  const recorder = useAudioRecorder(options, (status) => {
    if (!recording.current || !status.isFinished || ended.current) return;
    ended.current = true;
    interrupted.current?.();
  });

  useEffect(() => {
    interrupted.current = onInterrupted;
  }, [onInterrupted]);

  // Left while recording: the microphone stops (the file is the caller's to delete).
  useEffect(
    () => () => {
      if (!recording.current) return;
      recording.current = false;
      if (!ended.current) recorder.stop().catch(() => undefined);
    },
    [recorder],
  );

  // One object per recorder: the bar reads it on a timer that a new object would restart.
  return useMemo<VoiceRecorder>(
    () => ({
      async start({ ask = true } = {}) {
        if (!(await microphoneAllowed({ ask }))) return 'denied';
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        try {
          await recorder.prepareToRecordAsync();
          ended.current = false;
          file.current = recorder.uri;
          recorder.record();
        } catch (error) {
          await leaveRecordingMode();
          throw error;
        }
        recording.current = true;
        return 'recording';
      },
      async stop() {
        if (!recording.current) return null;
        recording.current = false;
        try {
          if (!ended.current) await recorder.stop();
        } finally {
          await leaveRecordingMode();
        }
        return recorder.uri ?? file.current;
      },
      uri: () => file.current,
      read() {
        const status = recorder.getStatus();
        return { durationMs: status.durationMillis, level: levelOf(status.metering) };
      },
    }),
    [recorder],
  );
}

/** How often the bar reads the microphone, in ms. */
export const LEVEL_POLL_MS = 100;

/** What the recording bar shows: the time recorded, and the last levels heard (newest last). */
export interface RecorderLevels {
  durationMs: number;
  levels: readonly number[];
}

function silence(bars: number): RecorderLevels {
  return { durationMs: 0, levels: Array.from({ length: bars }, () => 0) };
}

/**
 * Reads the microphone every `LEVEL_POLL_MS` while `active`: the time recorded and the last
 * `bars` levels. Starts again from silence at each recording.
 */
export function useRecorderLevels(
  recorder: VoiceRecorder,
  active: boolean,
  bars: number,
): RecorderLevels {
  const [state, setState] = useState(() => silence(bars));

  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => {
      const { durationMs, level } = recorder.read();
      setState((previous) => ({
        durationMs,
        levels: [...previous.levels.slice(previous.levels.length - bars + 1), level],
      }));
    }, LEVEL_POLL_MS);
    return () => {
      clearInterval(timer);
      setState(silence(bars));
    };
  }, [recorder, active, bars]);

  return state;
}
