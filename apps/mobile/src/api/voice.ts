import {
  transcriptionResponseSchema,
  voiceSettingsSchema,
  voiceStatusResponseSchema,
  type VoiceStatusResponse,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps, type Settings } from './client';

/** Two minutes of AAC weigh up to 2 MB, and the recognition may load its model first. */
const TRANSCRIPTION_TIMEOUT_MS = 60_000;

/**
 * The client of the voice routes (#410, #411): the state of the voice services, the dictation and
 * the voice chosen. Same rules as the API client (access code, no redirect, timeout); an error of
 * the server keeps its message, in French.
 */
export interface VoiceClient {
  /**
   * Whether the recognition and the voice are ready, with their models, the voices offered and the
   * voice by default. A service slow or absent comes as `ready: false`, never as a failure.
   */
  status(): Promise<VoiceStatusResponse>;
  /**
   * The text heard in a recording, M4A (AAC) as `expo-audio` records it, 5 MB and 2 minutes at
   * most (`POST /voice/transcriptions`); empty when nothing was said. `signal` aborts it, as a
   * failure `offline`.
   */
  transcribe(recording: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Promise<string>;
  /** The voice Murphy speaks with: the one chosen, or the voice by default. */
  getVoice(): Promise<string>;
  /** Chooses the voice, one of those `status()` offers: gives it back as the server names it. */
  putVoice(voice: string): Promise<string>;
}

export function createVoiceClient(deps: ApiClientDeps): VoiceClient {
  const request = createRequester(deps);

  return {
    async status() {
      const data = await request({
        method: 'GET',
        path: '/voice',
        status: 200,
        conversationRoute: false,
      });
      return validate(voiceStatusResponseSchema, data);
    },
    async transcribe(recording, signal) {
      const data = await request({
        method: 'POST',
        path: '/voice/transcriptions',
        bytes: { data: recording, type: 'audio/mp4' },
        status: 200,
        conversationRoute: false,
        timeoutMs: TRANSCRIPTION_TIMEOUT_MS,
        ...(signal === undefined ? {} : { signal }),
      });
      return validate(transcriptionResponseSchema, data).text;
    },
    async getVoice() {
      const data = await request({
        method: 'GET',
        path: '/settings/voice',
        status: 200,
        conversationRoute: false,
      });
      return validate(voiceSettingsSchema, data).voice;
    },
    async putVoice(voice) {
      const data = await request({
        method: 'PUT',
        path: '/settings/voice',
        body: { voice },
        status: 200,
        conversationRoute: false,
      });
      return validate(voiceSettingsSchema, data).voice;
    },
  };
}

/** Where a player reads a sound from: its address, and the headers that load it. */
export interface SpeechSource {
  uri: string;
  headers: Readonly<Record<string, string>>;
}

/**
 * The voice reading `text` (`GET /voice/speech`), as a player (`expo-audio`) loads it: a WAV that
 * plays while the server makes it. The text, 600 characters at most (`speechChunks`), and the
 * voice to try go in the address; the access code in the `Authorization` header only.
 */
export function speechSource(settings: Settings, text: string, voice?: string): SpeechSource {
  const query = new URLSearchParams({ text, ...(voice === undefined ? {} : { voice }) });
  return {
    uri: `${settings.serverUrl}/voice/speech?${query.toString()}`,
    headers: { Authorization: `Bearer ${settings.accessToken}` },
  };
}
