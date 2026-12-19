import { UNCONFIGURED_VOICE_STATUS, voiceStatusResponseSchema } from '@murphy/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeVoiceService, type FakeVoiceService } from '../../test/fakeVoice.js';
import { buildTestApp } from '../../test/helpers.js';

const STT_MODEL = 'Systran/faster-whisper-small';
const TTS_MODEL = 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice';

const services: FakeVoiceService[] = [];

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
});

async function fakeService(models: string[]): Promise<FakeVoiceService> {
  const service = await startFakeVoiceService({ models });
  services.push(service);
  return service;
}

describe('GET /voice', () => {
  it('says « not configured » on a server without voice services', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/voice', headers: authHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(UNCONFIGURED_VOICE_STATUS);
  });

  it('gives the models and the voices of the services that answer', async () => {
    const stt = await fakeService([STT_MODEL]);
    const tts = await fakeService([TTS_MODEL]);
    const { app, authHeaders } = await buildTestApp({
      env: {
        VOICE_STT_URL: stt.baseUrl,
        VOICE_STT_MODEL: STT_MODEL,
        VOICE_TTS_URL: tts.baseUrl,
        VOICE_TTS_VOICES: 'Serena,Aiden',
      },
    });

    const response = await app.inject({ method: 'GET', url: '/voice', headers: authHeaders });

    expect(response.statusCode).toBe(200);
    const expected = {
      transcription: { ready: true, model: STT_MODEL },
      speech: { ready: true, model: TTS_MODEL, voices: ['Serena', 'Aiden'], voice: 'Serena' },
    };
    expect(voiceStatusResponseSchema.parse(response.json())).toEqual(expected);
    expect(response.json()).toEqual(expected);
  });

  it('answers 200 with the voice not ready when its service is down', async () => {
    const stt = await fakeService([STT_MODEL]);
    const tts = await fakeService([TTS_MODEL]);
    await tts.close();
    const { app, authHeaders } = await buildTestApp({
      env: { VOICE_STT_URL: stt.baseUrl, VOICE_STT_MODEL: STT_MODEL, VOICE_TTS_URL: tts.baseUrl },
    });

    const response = await app.inject({ method: 'GET', url: '/voice', headers: authHeaders });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      transcription: { ready: true },
      speech: { ready: false, model: TTS_MODEL },
    });
  });

  it('refuses a request without the access code', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/voice' });
    expect(response.statusCode).toBe(401);
  });
});
