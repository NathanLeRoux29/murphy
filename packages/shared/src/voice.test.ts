import { describe, expect, it } from 'vitest';
import { MAX_VOICES, UNCONFIGURED_VOICE_STATUS, voiceStatusResponseSchema } from './voice';

const READY = {
  transcription: { ready: true, model: 'deepdml/faster-whisper-large-v3-turbo-ct2' },
  speech: {
    ready: true,
    model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice',
    voices: ['Serena', 'Aiden'],
    voice: 'Serena',
  },
};

describe('voiceStatusResponseSchema', () => {
  it('accepts both services ready, with their models and the voices', () => {
    expect(voiceStatusResponseSchema.parse(READY)).toEqual(READY);
  });

  it('accepts the state of a server without voice services', () => {
    expect(voiceStatusResponseSchema.parse(UNCONFIGURED_VOICE_STATUS)).toEqual({
      transcription: { ready: false, model: null },
      speech: { ready: false, model: null, voices: [], voice: null },
    });
  });

  it('accepts a configured service that does not answer: its model, not ready', () => {
    const down = { ...READY, speech: { ...READY.speech, ready: false } };
    expect(voiceStatusResponseSchema.parse(down)).toEqual(down);
  });

  it('rejects a ready service without a model', () => {
    const answer = { ...READY, transcription: { ready: true, model: null } };
    expect(voiceStatusResponseSchema.safeParse(answer).success).toBe(false);
  });

  it('rejects a default voice that is not among the voices', () => {
    const answer = { ...READY, speech: { ...READY.speech, voice: 'Vivian' } };
    expect(voiceStatusResponseSchema.safeParse(answer).success).toBe(false);
  });

  it('rejects an empty or missing part', () => {
    expect(
      voiceStatusResponseSchema.safeParse({ transcription: READY.transcription }).success,
    ).toBe(false);
    const emptyVoice = { ...READY, speech: { ...READY.speech, voices: [''], voice: '' } };
    expect(voiceStatusResponseSchema.safeParse(emptyVoice).success).toBe(false);
  });

  it('accepts at most MAX_VOICES voices', () => {
    const voices = (count: number): string[] =>
      Array.from({ length: count }, (_, index) => `Voix${String(index)}`);
    const speech = (count: number) => ({
      ...READY,
      speech: { ...READY.speech, voices: voices(count), voice: 'Voix0' },
    });
    expect(MAX_VOICES).toBe(50);
    expect(voiceStatusResponseSchema.safeParse(speech(MAX_VOICES)).success).toBe(true);
    expect(voiceStatusResponseSchema.safeParse(speech(MAX_VOICES + 1)).success).toBe(false);
  });
});
