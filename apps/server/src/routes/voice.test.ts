import {
  MAX_SPEECH_CHARS,
  MAX_TRANSCRIPT_CHARS,
  MAX_TRANSCRIPTION_BYTES,
  transcriptionResponseSchema,
  UNCONFIGURED_VOICE_STATUS,
  voiceStatusResponseSchema,
} from '@murphy/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FAKE_TRANSCRIPT,
  startFakeVoiceService,
  type FakeVoiceService,
} from '../../test/fakeVoice.js';
import { buildTestApp, type TestApp } from '../../test/helpers.js';
import { m4a, ogg, wav } from '../../test/recordings.js';
import { VOICE_KEY } from '../db/settings.js';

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

interface VoiceTest extends TestApp {
  stt: FakeVoiceService;
  tts: FakeVoiceService;
}

/** An app whose voice services are the fakes: the voices Serena and Aiden, Serena by default. */
async function voiceApp(env: Record<string, string> = {}): Promise<VoiceTest> {
  const stt = await fakeService([STT_MODEL]);
  const tts = await fakeService([TTS_MODEL]);
  const test = await buildTestApp({
    env: {
      VOICE_STT_URL: stt.baseUrl,
      VOICE_STT_MODEL: STT_MODEL,
      VOICE_TTS_URL: tts.baseUrl,
      VOICE_TTS_VOICES: 'Serena,Aiden',
      ...env,
    },
  });
  return { ...test, stt, tts };
}

function expectError(response: LightMyRequestResponse, status: number, message: string): void {
  expect(response.statusCode).toBe(status);
  expect(response.json()).toEqual({ error: { code: expect.any(String) as string, message } });
}

function sendRecording(
  test: TestApp,
  payload: Buffer,
  contentType = 'audio/mp4',
): Promise<LightMyRequestResponse> {
  return test.app.inject({
    method: 'POST',
    url: '/voice/transcriptions',
    headers: { ...test.authHeaders, 'content-type': contentType },
    payload,
  });
}

describe('POST /voice/transcriptions', () => {
  it('gives the text of an M4A recording, sent to the recognition in French', async () => {
    const test = await voiceApp();
    const recording = m4a({ seconds: 4 });

    const response = await sendRecording(test, recording);

    expect(response.statusCode).toBe(200);
    expect(transcriptionResponseSchema.parse(response.json())).toEqual({ text: FAKE_TRANSCRIPT });
    const body = test.stt.bodies[0] ?? Buffer.alloc(0);
    expect(body.includes(recording)).toBe(true);
    expect(body.toString('latin1')).toMatch(/name="language"\r\n\r\nfr\r\n/);
    expect(body.toString('latin1')).toContain(STT_MODEL);
  });

  it('takes the M4A, Ogg and WAV recordings, whatever their audio type says', async () => {
    const test = await voiceApp();
    for (const [payload, type] of [
      [m4a({ seconds: 1 }), 'audio/x-m4a'],
      [m4a({ seconds: 1 }), 'audio/m4a'],
      [ogg({ codec: 'opus', seconds: 1 }), 'audio/ogg'],
      [wav({ seconds: 1, sampleRate: 16_000 }), 'audio/wav'],
      [wav({ seconds: 1, sampleRate: 16_000 }), 'audio/mpeg'],
    ] as const) {
      expect((await sendRecording(test, payload, type)).statusCode).toBe(200);
    }
    expect(test.stt.bodies).toHaveLength(5);
  });

  it('takes 2 minutes, and refuses more', async () => {
    const test = await voiceApp();
    expect((await sendRecording(test, m4a({ seconds: 120.4 }))).statusCode).toBe(200);
    expectError(
      await sendRecording(test, m4a({ seconds: 125 })),
      400,
      'L’enregistrement dépasse 2 minutes.',
    );
    expect(test.stt.bodies).toHaveLength(1);
  });

  it('refuses an empty recording and an unreadable one', async () => {
    const test = await voiceApp();
    expectError(await sendRecording(test, Buffer.alloc(0)), 400, 'L’enregistrement est vide.');
    expectError(
      await sendRecording(test, m4a({ seconds: 3, withoutMoov: true })),
      400,
      'L’enregistrement est illisible.',
    );
    expect(test.stt.bodies).toHaveLength(0);
  });

  it('refuses a sound of another format, and a body that is not a sound (415)', async () => {
    const test = await voiceApp();
    const message = 'Le son doit être un enregistrement M4A (AAC), Ogg ou WAV.';
    expectError(
      await sendRecording(test, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0]), 'audio/webm'),
      415,
      message,
    );
    expectError(
      await sendRecording(test, Buffer.from('{"son":1}'), 'application/json'),
      415,
      message,
    );
    expectError(await sendRecording(test, m4a({ seconds: 1 }), 'text/plain'), 415, message);
    expect(test.stt.bodies).toHaveLength(0);
  });

  it('refuses a recording heavier than 5 MB (413)', async () => {
    const test = await voiceApp();
    const heavy = Buffer.concat([m4a({ seconds: 1 }), Buffer.alloc(MAX_TRANSCRIPTION_BYTES)]);
    expectError(await sendRecording(test, heavy), 413, 'L’enregistrement dépasse 5 Mo.');
  });

  it('says so when the recognition is not configured, or does not answer (503)', async () => {
    const bare = await buildTestApp();
    expectError(
      await sendRecording(bare, m4a({ seconds: 1 })),
      503,
      'La reconnaissance vocale n’est pas configurée sur le serveur.',
    );

    const test = await voiceApp();
    test.stt.behavior.status = 500;
    expectError(
      await sendRecording(test, m4a({ seconds: 1 })),
      503,
      'La reconnaissance vocale ne répond pas. Réessaie dans un instant.',
    );
  });

  it('cuts a text heard longer than the app takes', async () => {
    const test = await voiceApp();
    test.stt.behavior.transcript = `${'a'.repeat(MAX_TRANSCRIPT_CHARS - 1)}😀 et la suite`;
    const response = await sendRecording(test, m4a({ seconds: 1 }));
    expect(response.statusCode).toBe(200);
    const { text } = transcriptionResponseSchema.parse(response.json());
    // Never half an emoji: the cut falls before it.
    expect(text).toBe('a'.repeat(MAX_TRANSCRIPT_CHARS - 1));
  });

  it('takes 30 recordings a minute at most (429)', async () => {
    const test = await voiceApp();
    const recording = m4a({ seconds: 1 });
    for (let i = 0; i < 30; i += 1) {
      expect((await sendRecording(test, recording)).statusCode).toBe(200);
    }
    expect((await sendRecording(test, recording)).statusCode).toBe(429);
  });

  it('refuses a request without the access code', async () => {
    const test = await voiceApp();
    const response = await test.app.inject({
      method: 'POST',
      url: '/voice/transcriptions',
      headers: { 'content-type': 'audio/mp4' },
      payload: m4a({ seconds: 1 }),
    });
    expect(response.statusCode).toBe(401);
    expect(test.stt.bodies).toHaveLength(0);
  });
});

function speak(test: TestApp, payload: unknown): Promise<LightMyRequestResponse> {
  return test.app.inject({
    method: 'POST',
    url: '/voice/speech',
    headers: test.authHeaders,
    payload: payload as Record<string, unknown>,
  });
}

function speechAsked(test: VoiceTest, index = 0): Record<string, unknown> {
  return JSON.parse(test.tts.bodies[index]?.toString('utf8') ?? 'null') as Record<string, unknown>;
}

describe('POST /voice/speech', () => {
  it('relays the WAV of the voice, in the voice by default', async () => {
    const test = await voiceApp();

    const response = await speak(test, { text: '  Il fera beau\n demain.  ' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('audio/wav');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.rawPayload.toString('latin1', 0, 4)).toBe('RIFF');
    expect(response.rawPayload).toHaveLength(44 + 3 * 4_800);
    expect(speechAsked(test)).toMatchObject({
      model: TTS_MODEL,
      input: 'Il fera beau demain.',
      voice: 'Serena',
      language: 'French',
      response_format: 'wav',
      stream: true,
    });
  });

  it('speaks in the chosen voice, or in the voice asked to try', async () => {
    const test = await voiceApp();
    test.db.settings.put(VOICE_KEY, JSON.stringify({ voice: 'Aiden' }));
    expect((await speak(test, { text: 'Bonjour.' })).statusCode).toBe(200);
    expect(speechAsked(test, 0)['voice']).toBe('Aiden');
    expect((await speak(test, { text: 'Bonjour.', voice: 'serena' })).statusCode).toBe(200);
    expect(speechAsked(test, 1)['voice']).toBe('Serena');
  });

  it('serves the same by GET, the text in the address, for a player that reads it', async () => {
    const test = await voiceApp();
    const response = await test.app.inject({
      method: 'GET',
      url: '/voice/speech',
      query: { text: 'Bonjour à toi.', voice: 'Aiden' },
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('audio/wav');
    expect(speechAsked(test)).toMatchObject({ input: 'Bonjour à toi.', voice: 'Aiden' });
    // As the app builds the address (URLSearchParams): the spaces are `+`.
    const query = new URLSearchParams({ text: 'Il fera 12 °C & du vent ?' }).toString();
    const encoded = await test.app.inject({
      method: 'GET',
      url: `/voice/speech?${query}`,
      headers: test.authHeaders,
    });
    expect(encoded.statusCode).toBe(200);
    expect(speechAsked(test, 1)).toMatchObject({ input: 'Il fera 12 °C & du vent ?' });
  });

  it('ignores an unknown parameter of the address, and tells an unknown key of the body', async () => {
    const test = await voiceApp();
    const response = await test.app.inject({
      method: 'GET',
      url: '/voice/speech',
      query: { text: 'Bonjour.', _: '1734620000' },
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(200);
    expectError(
      await speak(test, { text: 'Oui.', speed: 2 }),
      400,
      'Le texte à lire ne prend que « text » et « voice ».',
    );
  });

  it('takes only JSON: a sound sent to read, or as a setting, is refused (415)', async () => {
    const test = await voiceApp();
    for (const [method, url] of [
      ['POST', '/voice/speech'],
      ['PUT', '/settings/voice'],
    ] as const) {
      const response = await test.app.inject({
        method,
        url,
        headers: { ...test.authHeaders, 'content-type': 'audio/wav' },
        payload: wav({ seconds: 1, sampleRate: 16_000 }),
      });
      expect(response.statusCode).toBe(415);
    }
    expect(test.tts.bodies).toHaveLength(0);
  });

  it('refuses an empty text, one too long, and a voice not offered', async () => {
    const test = await voiceApp();
    const textMessage = 'Le texte à lire doit compter de 1 à 600 caractères.';
    expectError(await speak(test, { text: '  ' }), 400, textMessage);
    expectError(await speak(test, { text: 'a'.repeat(MAX_SPEECH_CHARS + 1) }), 400, textMessage);
    expectError(await speak(test, {}), 400, textMessage);
    expectError(
      await speak(test, { text: 'Oui.', voice: 'Vivian' }),
      400,
      'Voix inconnue : choisis parmi Serena, Aiden.',
    );
    expect(test.tts.bodies).toHaveLength(0);
  });

  it('says so when the voice is not configured, or does not answer (503)', async () => {
    const bare = await buildTestApp();
    expectError(
      await speak(bare, { text: 'Oui.' }),
      503,
      'La voix de Murphy n’est pas configurée sur le serveur.',
    );

    const test = await voiceApp();
    test.tts.behavior.status = 500;
    expectError(
      await speak(test, { text: 'Oui.' }),
      503,
      'La voix de Murphy ne répond pas. Réessaie dans un instant.',
    );
  });

  it('cuts the voice when the client leaves while the sound streams', async () => {
    const test = await voiceApp();
    test.tts.behavior.speechChunks = 1_000;
    test.tts.behavior.speechChunkGapMs = 20;
    const address = await test.app.listen({ port: 0, host: '127.0.0.1' });
    const client = new AbortController();
    const response = await fetch(`${address}/voice/speech`, {
      method: 'POST',
      headers: { ...test.authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Une très longue phrase.' }),
      signal: client.signal,
    });
    expect(response.status).toBe(200);
    await response.body?.getReader().read();
    client.abort();
    await expect.poll(() => test.tts.requests.at(-1)?.closed).toBe(true);
  });

  it('refuses a request without the access code', async () => {
    const test = await voiceApp();
    const response = await test.app.inject({
      method: 'POST',
      url: '/voice/speech',
      payload: { text: 'Oui.' },
    });
    expect(response.statusCode).toBe(401);
    expect(test.tts.bodies).toHaveLength(0);
  });
});

describe('GET and PUT /settings/voice', () => {
  function putVoice(test: TestApp, payload: unknown): Promise<LightMyRequestResponse> {
    return test.app.inject({
      method: 'PUT',
      url: '/settings/voice',
      headers: test.authHeaders,
      payload: payload as Record<string, unknown>,
    });
  }

  function getVoice(test: TestApp): Promise<LightMyRequestResponse> {
    return test.app.inject({ method: 'GET', url: '/settings/voice', headers: test.authHeaders });
  }

  it('gives the voice by default when none is chosen', async () => {
    const test = await voiceApp();
    const response = await getVoice(test);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ voice: 'Serena' });
  });

  it('stores the voice chosen, written as the server names it, and gives it back', async () => {
    const test = await voiceApp();
    const put = await putVoice(test, { voice: 'aiden' });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ voice: 'Aiden' });
    expect(JSON.parse(test.db.settings.get(VOICE_KEY) ?? 'null')).toEqual({ voice: 'Aiden' });
    expect((await getVoice(test)).json()).toEqual({ voice: 'Aiden' });
  });

  it('refuses a voice not offered, or no voice at all', async () => {
    const test = await voiceApp();
    expectError(
      await putVoice(test, { voice: 'Vivian' }),
      400,
      'Voix inconnue : choisis parmi Serena, Aiden.',
    );
    expectError(
      await putVoice(test, { voix: 'Aiden' }),
      400,
      'Voix inconnue : choisis parmi Serena, Aiden.',
    );
    expect(test.db.settings.get(VOICE_KEY)).toBeUndefined();
  });

  it('falls back on the voice by default when the stored one is no longer offered, or unreadable', async () => {
    const test = await voiceApp({ VOICE_TTS_VOICE: 'Aiden' });
    test.db.settings.put(VOICE_KEY, JSON.stringify({ voice: 'Vivian' }));
    expect((await getVoice(test)).json()).toEqual({ voice: 'Aiden' });
    test.db.settings.put(VOICE_KEY, '{pas du JSON');
    expect((await getVoice(test)).json()).toEqual({ voice: 'Aiden' });
  });

  it('says so when the voice is not configured (503)', async () => {
    const bare = await buildTestApp();
    const message = 'La voix de Murphy n’est pas configurée sur le serveur.';
    expectError(await getVoice(bare), 503, message);
    expectError(await putVoice(bare, { voice: 'Serena' }), 503, message);
  });
});
