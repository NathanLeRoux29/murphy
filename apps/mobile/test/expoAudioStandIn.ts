/**
 * The stand-in of `expo-audio`, mapped onto the module by jest.config.js (`moduleNameMapper`) for
 * every test: the recorder and the player are native objects that do not exist under Jest (the
 * generic mock of jest-expo has neither). The stand-in keeps what the app asks in memory and lets
 * the tests play the microphone: its permission, the time recorded, the level heard, a failure.
 *
 * The constants of the recording options are the real ones of the package.
 */
import { useState } from 'react';

export {
  AudioQuality,
  IOSOutputFormat,
  RecordingPresets,
} from '../node_modules/expo-audio/build/RecordingConstants';

/** What the stand-in answers, and what the app asked since the last reset. */
export const audioFake = {
  /** The answer to the permission's request. */
  permission: 'granted' as 'granted' | 'denied',
  /** `prepareToRecordAsync` fails with this error, when set. */
  prepareError: null as Error | null,
  /** The recorders created, in order. */
  recorders: [] as FakeRecorder[],
  /** The audio modes asked, in order. */
  modes: [] as unknown[],
  nextFile: 1,
};

/** Empties the stand-in between tests. */
export function resetExpoAudio(): void {
  audioFake.permission = 'granted';
  audioFake.prepareError = null;
  audioFake.recorders.length = 0;
  audioFake.modes.length = 0;
  audioFake.nextFile = 1;
}

/** The last recorder created: the one the screen under test holds. */
export function lastRecorder(): FakeRecorder {
  const recorder = audioFake.recorders.at(-1);
  if (recorder === undefined) throw new Error('Aucun enregistreur créé.');
  return recorder;
}

/** A recorder of `expo-audio`: the test moves its time and its level by hand. */
export class FakeRecorder {
  readonly options: unknown;
  isRecording = false;
  uri: string | null = null;
  /** The time recorded, which the test sets. */
  durationMillis = 0;
  /** The level heard, in dBFS, which the test sets. */
  metering: number | undefined = -160;
  released = false;
  stops = 0;
  /** The first `statusListener` given to `useAudioRecorder`, as the real hook keeps it. */
  statusListener: ((status: unknown) => void) | undefined;

  constructor(options: unknown) {
    this.options = options;
    audioFake.recorders.push(this);
  }

  prepareToRecordAsync(): Promise<void> {
    if (audioFake.prepareError !== null) return Promise.reject(audioFake.prepareError);
    this.uri = `file:///cache/Audio/recording-${String(audioFake.nextFile)}.m4a`;
    audioFake.nextFile += 1;
    return Promise.resolve();
  }

  record(): void {
    this.isRecording = true;
  }

  stop(): Promise<void> {
    this.stops += 1;
    this.isRecording = false;
    return Promise.resolve();
  }

  getStatus() {
    return {
      canRecord: this.uri !== null,
      isRecording: this.isRecording,
      durationMillis: this.durationMillis,
      fileSize: 0,
      mediaServicesDidReset: false,
      metering: this.metering,
      url: this.uri,
    };
  }

  release(): void {
    this.released = true;
  }

  /** The recorder tells its status, as `recordingStatusUpdate` does (an end, an error). */
  emitStatus(status: {
    isFinished: boolean;
    hasError: boolean;
    error: string | null;
    url: string | null;
  }): void {
    this.statusListener?.({ id: '1', ...status });
  }
}

/** One recorder per component, kept between renders, as the real hook does. */
export function useAudioRecorder(
  options: unknown,
  statusListener?: (status: unknown) => void,
): FakeRecorder {
  // Like the real hook, the recorder keeps the first listener it is given.
  const [recorder] = useState(() => {
    const created = new FakeRecorder(options);
    created.statusListener = statusListener;
    return created;
  });
  return recorder;
}

export function requestRecordingPermissionsAsync() {
  const granted = audioFake.permission === 'granted';
  return Promise.resolve({
    granted,
    status: audioFake.permission,
    canAskAgain: granted,
    expires: 'never',
  });
}

export function setAudioModeAsync(mode: unknown): Promise<void> {
  audioFake.modes.push(mode);
  return Promise.resolve();
}
