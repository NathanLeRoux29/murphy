import { UNCONFIGURED_VOICE_STATUS, voiceStatusResponseSchema } from '@murphy/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeVoiceService, type FakeVoiceService } from '../../test/fakeVoice.js';
import { startLocalHttpServer } from '../../test/httpServer.js';
import { manualTimers } from '../../test/timers.js';
import type { VoiceConfig } from '../config.js';
import {
  createVoiceAvailability,
  VOICE_CHECK_TIMEOUT_MS,
  VOICE_STATUS_CACHE_MS,
} from './availability.js';

const STT_MODEL = 'deepdml/faster-whisper-large-v3-turbo-ct2';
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

function voiceConfig(stt: string | null, tts: string | null): VoiceConfig {
  return {
    transcription: stt === null ? null : { url: stt, model: STT_MODEL },
    speech:
      tts === null
        ? null
        : { url: tts, model: TTS_MODEL, voices: ['Serena', 'Aiden'], voice: 'Serena' },
  };
}

/** A clock moved by hand, in ms. */
function clock(): { now: () => number; advance: (ms: number) => void } {
  let time = 0;
  return {
    now: () => time,
    advance: (ms) => {
      time += ms;
    },
  };
}

/** Resolves once `predicate` holds, checked at each turn of the event loop. */
async function until(predicate: () => boolean): Promise<void> {
  while (!predicate()) await new Promise((resolve) => setImmediate(resolve));
}

describe('createVoiceAvailability', () => {
  it('says « not configured » without asking anything when no service is set', async () => {
    const availability = createVoiceAvailability(voiceConfig(null, null));
    await expect(availability.status()).resolves.toEqual(UNCONFIGURED_VOICE_STATUS);
  });

  it('gives both services ready once each lists its model', async () => {
    const stt = await fakeService(['Systran/faster-whisper-small', STT_MODEL]);
    const tts = await fakeService([TTS_MODEL]);
    const availability = createVoiceAvailability(voiceConfig(stt.baseUrl, tts.baseUrl));

    const status = await availability.status();

    expect(status).toEqual({
      transcription: { ready: true, model: STT_MODEL },
      speech: { ready: true, model: TTS_MODEL, voices: ['Serena', 'Aiden'], voice: 'Serena' },
    });
    expect(voiceStatusResponseSchema.parse(status)).toEqual(status);
    expect(stt.requests.map((request) => [request.method, request.path])).toEqual([
      ['GET', '/v1/models'],
    ]);
    expect(tts.requests.map((request) => [request.method, request.path])).toEqual([
      ['GET', '/v1/models'],
    ]);
  });

  it('keeps one service without the other', async () => {
    const stt = await fakeService([STT_MODEL]);
    const availability = createVoiceAvailability(voiceConfig(stt.baseUrl, null));
    await expect(availability.status()).resolves.toEqual({
      transcription: { ready: true, model: STT_MODEL },
      speech: UNCONFIGURED_VOICE_STATUS.speech,
    });
  });

  it('says not ready when the service does not have the model', async () => {
    const stt = await fakeService(['Systran/faster-whisper-small']);
    const availability = createVoiceAvailability(voiceConfig(stt.baseUrl, null));
    await expect(availability.status()).resolves.toMatchObject({
      transcription: { ready: false, model: STT_MODEL },
    });
  });

  it('says not ready when the service answers an error', async () => {
    const tts = await fakeService([TTS_MODEL]);
    tts.behavior.status = 503;
    const availability = createVoiceAvailability(voiceConfig(null, tts.baseUrl));
    await expect(availability.status()).resolves.toEqual({
      transcription: UNCONFIGURED_VOICE_STATUS.transcription,
      speech: { ready: false, model: TTS_MODEL, voices: ['Serena', 'Aiden'], voice: 'Serena' },
    });
  });

  it('says not ready when nothing listens at the address', async () => {
    const tts = await fakeService([TTS_MODEL]);
    await tts.close();
    const availability = createVoiceAvailability(voiceConfig(tts.baseUrl, null));
    await expect(availability.status()).resolves.toMatchObject({
      transcription: { ready: false },
    });
  });

  it.each([
    ['not JSON', 'pas du json'],
    ['without a list', JSON.stringify({ object: 'list' })],
    ['with malformed entries', JSON.stringify({ data: [42, { id: 7 }, null] })],
    ['too large', JSON.stringify({ data: [{ id: STT_MODEL }], pad: 'x'.repeat(300_000) })],
  ])('says not ready for an answer %s', async (_case, body) => {
    const server = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(body);
    });
    const availability = createVoiceAvailability(voiceConfig(`${server.url}/v1`, null));
    try {
      await expect(availability.status()).resolves.toMatchObject({
        transcription: { ready: false, model: STT_MODEL },
      });
    } finally {
      await server.close();
    }
  });

  it('says not ready once the short delay elapses, without waiting for the service', async () => {
    const stt = await fakeService([STT_MODEL]);
    stt.behavior.hang = true;
    const timers = manualTimers();
    const availability = createVoiceAvailability(voiceConfig(stt.baseUrl, null), { timers });

    const status = availability.status();
    await until(() => stt.requests.length === 1);
    timers.advance(VOICE_CHECK_TIMEOUT_MS);

    await expect(status).resolves.toMatchObject({ transcription: { ready: false } });
    expect(timers.pending()).toBe(0);
    expect(VOICE_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(3_000);
  });

  it('keeps the answer a short while, then asks again', async () => {
    const stt = await fakeService([STT_MODEL]);
    const time = clock();
    const availability = createVoiceAvailability(voiceConfig(stt.baseUrl, null), {
      now: time.now,
    });

    await expect(availability.status()).resolves.toMatchObject({ transcription: { ready: true } });
    stt.behavior.status = 500;
    time.advance(VOICE_STATUS_CACHE_MS - 1);
    await expect(availability.status()).resolves.toMatchObject({ transcription: { ready: true } });
    expect(stt.requests).toHaveLength(1);

    time.advance(1);
    await expect(availability.status()).resolves.toMatchObject({ transcription: { ready: false } });
    expect(stt.requests).toHaveLength(2);
    expect(VOICE_STATUS_CACHE_MS).toBeLessThanOrEqual(30_000);
  });

  it('shares one check between requests that come together', async () => {
    const stt = await fakeService([STT_MODEL]);
    const tts = await fakeService([TTS_MODEL]);
    const availability = createVoiceAvailability(voiceConfig(stt.baseUrl, tts.baseUrl));

    const answers = await Promise.all([
      availability.status(),
      availability.status(),
      availability.status(),
    ]);

    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(stt.requests).toHaveLength(1);
    expect(tts.requests).toHaveLength(1);
  });

  it('checks one service without waiting for the other', async () => {
    const stt = await fakeService([STT_MODEL]);
    const tts = await fakeService([TTS_MODEL]);
    tts.behavior.hang = true;
    const timers = manualTimers();
    const availability = createVoiceAvailability(voiceConfig(stt.baseUrl, tts.baseUrl), {
      timers,
    });

    const status = availability.status();
    // The recognition has answered, and its delay is cleared: only that of the voice is left.
    await until(() => tts.requests.length === 1 && timers.pending() === 1);
    timers.advance(VOICE_CHECK_TIMEOUT_MS);

    await expect(status).resolves.toMatchObject({
      transcription: { ready: true },
      speech: { ready: false },
    });
  });
});
