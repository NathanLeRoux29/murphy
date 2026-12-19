import { z } from 'zod';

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
