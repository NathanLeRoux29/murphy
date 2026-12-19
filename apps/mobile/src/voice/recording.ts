import { MAX_TRANSCRIPTION_SECONDS } from '@murphy/shared';
import { AudioQuality, IOSOutputFormat, type RecordingOptions } from 'expo-audio';

/** A dictation stops by itself after 2 minutes: the most the server transcribes (#411). */
export const MAX_DICTATION_MS = MAX_TRANSCRIPTION_SECONDS * 1000;

/**
 * How the phone records a dictation (#413): AAC in an M4A, the format the server reads, in mono,
 * at 16 kHz (what Whisper listens to) and 32 kb/s. Two minutes weigh about 480 kB, far from the
 * 5 MB the server accepts. The level of the microphone comes with the state (`metering`).
 */
export const DICTATION_RECORDING: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 16_000,
  numberOfChannels: 1,
  bitRate: 32_000,
  isMeteringEnabled: true,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM },
  web: { mimeType: 'audio/webm', bitsPerSecond: 32_000 },
};

/** Below this level, in dBFS, the microphone hears nothing worth showing. */
const SILENCE_DB = -60;

/**
 * The level of the microphone, from 0 (silence) to 1 (as loud as it records), from what the
 * recorder measures in dBFS (`metering`, from about -160 to 0).
 */
export function levelOf(metering: number | undefined): number {
  if (metering === undefined || Number.isNaN(metering)) return 0;
  return Math.min(1, Math.max(0, (metering - SILENCE_DB) / -SILENCE_DB));
}

/** The time recorded, as the bar shows it: `0:07`, `1:05`. */
export function formatRecordingTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * The text of the field once the dictation is heard: what was written, then what was heard,
 * separated by a space (or by the line break already there). Nothing heard changes nothing.
 */
export function appendDictation(written: string, heard: string): string {
  const said = heard.trim();
  if (said === '') return written;
  if (written.trim() === '') return said;
  const kept = written.replace(/[ \t]+$/u, '');
  return kept.endsWith('\n') ? `${kept}${said}` : `${kept} ${said}`;
}
