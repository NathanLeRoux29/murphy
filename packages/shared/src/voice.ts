import { z } from 'zod';
import { cleanLineSchema } from './text';

/** The most voices the server may offer: the server refuses a longer `VOICE_TTS_VOICES`. */
export const MAX_VOICES = 50;

/** A model or a voice, as the voice services name them (`Serena`, `Qwen/Qwen3-TTS-…`). */
const nameSchema = z.string().min(1).max(200);

/**
 * The speech recognition of the server (Whisper): `ready` once the service answered with its
 * model, `model` null when the server has no recognition service configured.
 */
const transcriptionStatusSchema = z
  .object({ ready: z.boolean(), model: nameSchema.nullable() })
  .refine((status) => !status.ready || status.model !== null, {
    error: 'Un service prêt a un modèle.',
  });

/**
 * The voice of the server (Qwen3-TTS): the same, with the voices the owner may choose from and the
 * voice by default, which is one of them. Not configured: no model, no voice.
 */
const speechStatusSchema = z
  .object({
    ready: z.boolean(),
    model: nameSchema.nullable(),
    voices: z.array(nameSchema).max(MAX_VOICES),
    voice: nameSchema.nullable(),
  })
  .refine((status) => !status.ready || status.model !== null, {
    error: 'Un service prêt a un modèle.',
  })
  .refine((status) => status.voice === null || status.voices.includes(status.voice), {
    error: 'La voix par défaut fait partie des voix proposées.',
  });

/**
 * `GET /voice`: what the voice services of the server can do right now. The app hides the
 * microphone without recognition, and the speaker and the hands-free mode without voice.
 */
export const voiceStatusResponseSchema = z.object({
  transcription: transcriptionStatusSchema,
  speech: speechStatusSchema,
});
export type VoiceStatusResponse = z.infer<typeof voiceStatusResponseSchema>;

/** The state of a server without any voice service. */
export const UNCONFIGURED_VOICE_STATUS: VoiceStatusResponse = {
  transcription: { ready: false, model: null },
  speech: { ready: false, model: null, voices: [], voice: null },
};

/** The heaviest recording `POST /voice/transcriptions` takes: 2 minutes of AAC weigh about 2 MB. */
export const MAX_TRANSCRIPTION_BYTES = 5 * 1024 * 1024;

/** The longest recording, in seconds: the app stops recording there. */
export const MAX_TRANSCRIPTION_SECONDS = 120;

/** The longest text heard: 2 minutes of speech are about 2 000 characters. */
export const MAX_TRANSCRIPT_CHARS = 10_000;

/** The longest text `POST /voice/speech` reads at once: a few sentences (`speechChunks`). */
export const MAX_SPEECH_CHARS = 600;

/** A voice of the server, as `VOICE_TTS_VOICES` names it: `Serena`, `Aiden`. */
const voiceNameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

/** `POST /voice/transcriptions`: the text heard, in French. Empty when nothing was said. */
export const transcriptionResponseSchema = z.object({
  text: z.string().max(MAX_TRANSCRIPT_CHARS),
});
export type TranscriptionResponse = z.infer<typeof transcriptionResponseSchema>;

/**
 * `POST /voice/speech`: the text to read, on one line, and the voice when it is not the chosen
 * one (the ▶ of Réglages › Voix tries a voice before choosing it). The answer is the sound.
 */
export const speechRequestSchema = z.strictObject({
  text: cleanLineSchema(MAX_SPEECH_CHARS),
  voice: voiceNameSchema.optional(),
});
export type SpeechRequest = z.infer<typeof speechRequestSchema>;

/** The voice Murphy speaks with, the same everywhere: body and answers of `/settings/voice`. */
export const voiceSettingsSchema = z.strictObject({ voice: voiceNameSchema });
export type VoiceSettings = z.infer<typeof voiceSettingsSchema>;
