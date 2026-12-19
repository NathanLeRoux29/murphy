import { describe, expect, it } from 'vitest';
import {
  MAX_SPEECH_CHARS,
  MAX_TRANSCRIPT_CHARS,
  MAX_TRANSCRIPTION_BYTES,
  MAX_TRANSCRIPTION_SECONDS,
  MAX_VOICES,
  speechRequestSchema,
  transcriptionResponseSchema,
  UNCONFIGURED_VOICE_STATUS,
  voiceSettingsSchema,
  voiceStatusResponseSchema,
} from './voice';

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

describe('the limits of the voice routes', () => {
  it('takes a recording of 5 MB and 2 minutes at most, and 600 characters to read', () => {
    expect(MAX_TRANSCRIPTION_BYTES).toBe(5 * 1024 * 1024);
    expect(MAX_TRANSCRIPTION_SECONDS).toBe(120);
    expect(MAX_SPEECH_CHARS).toBe(600);
  });
});

describe('transcriptionResponseSchema', () => {
  it('accepts the text heard, even empty when nothing was said', () => {
    expect(transcriptionResponseSchema.parse({ text: 'Ajoute du pain.' })).toEqual({
      text: 'Ajoute du pain.',
    });
    expect(transcriptionResponseSchema.parse({ text: '' })).toEqual({ text: '' });
  });

  it('refuses a text longer than two minutes of speech can be', () => {
    expect(
      transcriptionResponseSchema.safeParse({ text: 'a'.repeat(MAX_TRANSCRIPT_CHARS + 1) }).success,
    ).toBe(false);
  });
});

describe('speechRequestSchema', () => {
  it('accepts a text to read, cleaned to one line, and a voice to try', () => {
    expect(speechRequestSchema.parse({ text: '  Bonjour\n toi.  ' })).toEqual({
      text: 'Bonjour toi.',
    });
    expect(speechRequestSchema.parse({ text: 'Essai.', voice: 'Aiden' })).toEqual({
      text: 'Essai.',
      voice: 'Aiden',
    });
  });

  it('refuses an empty text, one too long, and an unknown key', () => {
    expect(speechRequestSchema.safeParse({ text: ' \n ' }).success).toBe(false);
    expect(speechRequestSchema.safeParse({ text: 'a'.repeat(MAX_SPEECH_CHARS + 1) }).success).toBe(
      false,
    );
    expect(speechRequestSchema.parse({ text: 'a'.repeat(MAX_SPEECH_CHARS) }).text).toHaveLength(
      MAX_SPEECH_CHARS,
    );
    expect(speechRequestSchema.safeParse({ text: 'Oui.', speed: 2 }).success).toBe(false);
  });

  it('refuses a voice that is not a single name', () => {
    for (const voice of ['', 'Serena Aiden', '../x', 'a'.repeat(41)]) {
      expect(speechRequestSchema.safeParse({ text: 'Oui.', voice }).success).toBe(false);
    }
  });
});

describe('voiceSettingsSchema', () => {
  it('holds the chosen voice', () => {
    expect(voiceSettingsSchema.parse({ voice: 'Aiden' })).toEqual({ voice: 'Aiden' });
  });

  it('refuses no voice, a name that is not one, and an unknown key', () => {
    expect(voiceSettingsSchema.safeParse({}).success).toBe(false);
    expect(voiceSettingsSchema.safeParse({ voice: 'Ser ena' }).success).toBe(false);
    expect(voiceSettingsSchema.safeParse({ voice: 'Serena', speed: 1 }).success).toBe(false);
  });
});
