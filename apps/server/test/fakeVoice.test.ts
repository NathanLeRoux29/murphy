import { afterEach, describe, expect, it } from 'vitest';
import {
  FAKE_SPEECH_SAMPLE_RATE,
  FAKE_TRANSCRIPT,
  startFakeVoiceService,
  type FakeVoiceService,
} from './fakeVoice.js';

const services: FakeVoiceService[] = [];

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
});

async function start(
  behavior?: Parameters<typeof startFakeVoiceService>[0],
): Promise<FakeVoiceService> {
  const service = await startFakeVoiceService(behavior);
  services.push(service);
  return service;
}

describe('startFakeVoiceService', () => {
  it('lists the models it is given, under /v1', async () => {
    const service = await start({ models: ['modele-a', 'modele-b'] });
    expect(service.baseUrl).toBe(`${service.url}/v1`);
    const response = await fetch(`${service.baseUrl}/models`);
    expect(await response.json()).toEqual({
      object: 'list',
      data: [
        { id: 'modele-a', object: 'model' },
        { id: 'modele-b', object: 'model' },
      ],
    });
  });

  it('transcribes any sound into the fixed text, and keeps the body sent', async () => {
    const service = await start();
    const form = new FormData();
    form.append('model', 'modele');
    const response = await fetch(`${service.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      body: form,
    });
    expect(await response.json()).toEqual({ text: FAKE_TRANSCRIPT });
    expect(service.bodies[0]?.toString('utf8')).toContain('modele');
  });

  it('speaks a short silence, streamed in chunks', async () => {
    const service = await start({ speechChunks: 2, speechChunkBytes: 10 });
    const response = await fetch(`${service.baseUrl}/audio/speech`, {
      method: 'POST',
      body: JSON.stringify({ input: 'Bonjour.' }),
    });
    expect(response.headers.get('content-type')).toBe('audio/pcm');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.alloc(20));
    expect(JSON.parse(service.bodies[0]?.toString('utf8') ?? '')).toEqual({ input: 'Bonjour.' });
  });

  it('speaks a WAV of unknown size, as the voice streams it, when asked for wav', async () => {
    const service = await start({ speechChunks: 2, speechChunkBytes: 10 });
    const response = await fetch(`${service.baseUrl}/audio/speech`, {
      method: 'POST',
      body: JSON.stringify({ input: 'Bonjour.', response_format: 'wav' }),
    });
    expect(response.headers.get('content-type')).toBe('audio/wav');
    const wav = Buffer.from(await response.arrayBuffer());
    expect(wav.length).toBe(44 + 20);
    expect(wav.toString('latin1', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(4)).toBe(0xffffffff);
    expect(wav.readUInt32LE(24)).toBe(FAKE_SPEECH_SAMPLE_RATE);
    expect(wav.toString('latin1', 36, 40)).toBe('data');
    expect(wav.readUInt32LE(40)).toBe(0xffffffff);
    expect(wav.subarray(44)).toEqual(Buffer.alloc(20));
  });

  it('transcribes into the text it is told to', async () => {
    const service = await start();
    service.behavior.transcript = 'Autre texte.';
    const response = await fetch(`${service.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      body: new FormData(),
    });
    expect(await response.json()).toEqual({ text: 'Autre texte.' });
  });

  it('answers the status it is told to, on every route', async () => {
    const service = await start({ models: ['modele'] });
    service.behavior.status = 503;
    expect((await fetch(`${service.baseUrl}/models`)).status).toBe(503);
    expect((await fetch(`${service.baseUrl}/audio/speech`, { method: 'POST' })).status).toBe(503);
  });

  it('answers 404 elsewhere', async () => {
    const service = await start();
    expect((await fetch(`${service.url}/ailleurs`)).status).toBe(404);
  });
});
