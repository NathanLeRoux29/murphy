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
  /** Whether the microphone is already allowed, before any request (`getRecordingPermissionsAsync`). */
  granted: false,
  /**
   * How many times the permission was requested: on Android, each request opens the system's
   * window, even for a permission already given, and the app goes to the background meanwhile.
   */
  permissionRequests: 0,
  /** Called at each request, before its answer: the test plays what the system does meanwhile. */
  onPermissionRequest: null as (() => void) | null,
  /** `prepareToRecordAsync` fails with this error, when set. */
  prepareError: null as Error | null,
  /** The recorders created, in order. */
  recorders: [] as FakeRecorder[],
  /** The audio modes asked, in order. */
  modes: [] as unknown[],
  /** The players created, in order. */
  players: [] as FakePlayer[],
  nextFile: 1,
  /** Whether the players created can give the samples of their sound. */
  samplingSupported: true,
};

/** Empties the stand-in between tests. */
export function resetExpoAudio(): void {
  audioFake.permission = 'granted';
  audioFake.granted = false;
  audioFake.permissionRequests = 0;
  audioFake.onPermissionRequest = null;
  audioFake.prepareError = null;
  audioFake.recorders.length = 0;
  audioFake.modes.length = 0;
  audioFake.players.length = 0;
  audioFake.nextFile = 1;
  audioFake.samplingSupported = true;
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

function permissionResponse(granted: boolean) {
  return {
    granted,
    status: granted ? 'granted' : audioFake.permission,
    canAskAgain: granted || audioFake.permission === 'granted',
    expires: 'never',
  };
}

export function getRecordingPermissionsAsync() {
  return Promise.resolve(permissionResponse(audioFake.granted));
}

export function requestRecordingPermissionsAsync() {
  audioFake.permissionRequests += 1;
  audioFake.onPermissionRequest?.();
  audioFake.granted = audioFake.permission === 'granted';
  return Promise.resolve(permissionResponse(audioFake.granted));
}

export function setAudioModeAsync(mode: unknown): Promise<void> {
  audioFake.modes.push(mode);
  return Promise.resolve();
}

/** A sample of the sound a player plays (`audioSampleUpdate`). */
interface FakeSample {
  channels: { frames: number[] }[];
  timestamp: number;
}

/** What a player tells of its playback: the part the app reads. */
interface FakeStatus {
  playing: boolean;
  didJustFinish: boolean;
  isLoaded: boolean;
  error: string | null;
}

/** A player of `expo-audio`: the test makes it start, finish or fail by hand. */
export class FakePlayer {
  readonly source: unknown;
  readonly options: unknown;
  plays = 0;
  pauses = 0;
  removed = false;
  /** Whether the player can give the samples of its sound (`audioSampleUpdate`). */
  isAudioSamplingSupported = audioFake.samplingSupported;
  /** Whether the app asked for the samples of its sound. */
  samplingEnabled = false;
  private readonly listeners = new Set<(status: FakeStatus) => void>();
  private readonly sampleListeners = new Set<(sample: FakeSample) => void>();

  constructor(source: unknown, options: unknown) {
    this.source = source;
    this.options = options;
    audioFake.players.push(this);
  }

  play(): void {
    this.plays += 1;
  }

  pause(): void {
    this.pauses += 1;
  }

  remove(): void {
    this.removed = true;
    this.listeners.clear();
    this.sampleListeners.clear();
  }

  setAudioSamplingEnabled(enabled: boolean): void {
    this.samplingEnabled = enabled;
  }

  addListener(event: string, listener: (data: never) => void) {
    const listeners: Set<(data: never) => void> | null =
      event === 'playbackStatusUpdate'
        ? this.listeners
        : event === 'audioSampleUpdate'
          ? this.sampleListeners
          : null;
    listeners?.add(listener);
    return {
      remove: () => {
        listeners?.delete(listener);
      },
    };
  }

  /** Sends a sample of the sound played, one channel of `frames`, when the app asked for them. */
  sample(frames: number[]): void {
    if (!this.samplingEnabled) return;
    for (const listener of [...this.sampleListeners])
      listener({ channels: [{ frames }], timestamp: 0 });
  }

  /** Sends a status to the listeners, as the native player does. */
  emit(status: Partial<FakeStatus>): void {
    const full = { playing: false, didJustFinish: false, isLoaded: true, error: null, ...status };
    for (const listener of [...this.listeners]) listener(full);
  }

  /** The sound started. */
  start(): void {
    this.emit({ playing: true });
  }

  /** The sound played to its end. */
  finish(): void {
    this.emit({ playing: false, didJustFinish: true });
  }

  /** The sound could not be read. */
  fail(message = 'Source error'): void {
    this.emit({ error: message, isLoaded: false });
  }
}

export function createAudioPlayer(source: unknown, options?: unknown): FakePlayer {
  return new FakePlayer(source, options);
}
