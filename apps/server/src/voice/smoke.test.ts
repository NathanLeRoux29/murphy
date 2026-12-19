import { afterEach, describe, expect, it } from 'vitest';
import {
  FAKE_SPEECH_SAMPLE_RATE,
  FAKE_TRANSCRIPT,
  startFakeVoiceService,
  type FakeVoiceService,
} from '../../test/fakeVoice.js';
import { buildTestApp, TEST_TOKEN } from '../../test/helpers.js';
import { startLocalHttpServer } from '../../test/httpServer.js';
import type { VoiceConfig } from '../config.js';
import {
  formatVoiceSmokeReport,
  parseVoiceSmokeOptions,
  pcmToWav,
  runVoiceSmoke,
  runVoiceSmokeViaMurphy,
  SMOKE_SENTENCE,
  VoiceSmokeOptionsError,
  type VoiceSmokeResults,
} from './smoke.js';

const STT_MODEL = 'deepdml/faster-whisper-large-v3-turbo-ct2';
const TTS_MODEL = 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice';

const services: FakeVoiceService[] = [];

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
});

async function fakeService(): Promise<FakeVoiceService> {
  const service = await startFakeVoiceService();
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

const OPTIONS = { timeoutMs: 5_000, runs: 1 };

describe('SMOKE_SENTENCE', () => {
  it('is a French sentence of about 80 characters', () => {
    expect(SMOKE_SENTENCE.length).toBeGreaterThanOrEqual(70);
    expect(SMOKE_SENTENCE.length).toBeLessThanOrEqual(90);
  });
});

describe('pcmToWav', () => {
  it('wraps 16-bit mono PCM in a WAV header', () => {
    const pcm = Buffer.alloc(480);
    const wav = pcmToWav(pcm, 24_000);
    expect(wav.length).toBe(44 + 480);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(4)).toBe(36 + 480);
    expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ');
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(24_000);
    expect(wav.readUInt32LE(28)).toBe(48_000);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.toString('ascii', 36, 40)).toBe('data');
    expect(wav.readUInt32LE(40)).toBe(480);
  });
});

describe('runVoiceSmoke', () => {
  it('measures the first sound of the voice, then the transcription of what it said', async () => {
    const stt = await fakeService();
    const tts = await fakeService();

    const results = await runVoiceSmoke(voiceConfig(stt.baseUrl, tts.baseUrl), OPTIONS);

    expect(results.speech).toHaveLength(1);
    const speech = results.speech?.[0];
    expect(speech?.ok).toBe(true);
    if (speech?.ok !== true) return;
    expect(speech.firstAudioMs).toBeGreaterThanOrEqual(0);
    expect(speech.totalMs).toBeGreaterThanOrEqual(speech.firstAudioMs);
    // 3 chunks of 4 800 bytes, 16 bits at 24 kHz: 300 ms of sound.
    expect(speech.audioMs).toBe(300);

    expect(JSON.parse(tts.bodies[0]?.toString('utf8') ?? '')).toEqual({
      model: TTS_MODEL,
      input: SMOKE_SENTENCE,
      voice: 'Serena',
      language: 'French',
      response_format: 'pcm',
      stream: true,
      stream_format: 'audio',
    });
    expect(tts.requests[0]?.path).toBe('/v1/audio/speech');

    expect(results.transcription).toEqual([
      { ok: true, ms: expect.any(Number) as number, text: FAKE_TRANSCRIPT, audioMs: 300 },
    ]);
    expect(stt.requests[0]?.path).toBe('/v1/audio/transcriptions');
    const form = stt.bodies[0]?.toString('latin1') ?? '';
    expect(form).toMatch(/name="model"\r\n\r\ndeepdml\/faster-whisper-large-v3-turbo-ct2\r\n/);
    expect(form).toMatch(/name="language"\r\n\r\nfr\r\n/);
    expect(form).toMatch(/name="file"; filename="murphy-smoke\.wav"/);
    expect(form).toContain('RIFF');
  });

  it('transcribes a second of silence when the voice is not configured', async () => {
    const stt = await fakeService();

    const results = await runVoiceSmoke(voiceConfig(stt.baseUrl, null), OPTIONS);

    expect(results.speech).toBeNull();
    expect(results.transcription).toEqual([
      { ok: true, ms: expect.any(Number) as number, text: FAKE_TRANSCRIPT, audioMs: 1_000 },
    ]);
    const form = stt.bodies[0] ?? Buffer.alloc(0);
    // The WAV header, then one second of 16-bit silence at 16 kHz.
    expect(form.includes(pcmToWav(Buffer.alloc(32_000), 16_000))).toBe(true);
  });

  it('repeats each measure as many times as asked', async () => {
    const stt = await fakeService();
    const tts = await fakeService();

    const results = await runVoiceSmoke(voiceConfig(stt.baseUrl, tts.baseUrl), {
      ...OPTIONS,
      runs: 3,
    });

    expect(results.speech).toHaveLength(3);
    expect(results.transcription).toHaveLength(3);
    expect(tts.requests).toHaveLength(3);
    expect(stt.requests).toHaveLength(3);
  });

  it('skips the recognition when it is not configured', async () => {
    const tts = await fakeService();
    const results = await runVoiceSmoke(voiceConfig(null, tts.baseUrl), OPTIONS);
    expect(results.transcription).toBeNull();
    expect(results.speech?.[0]?.ok).toBe(true);
  });

  it('reports an HTTP error of each service, and the recognition still runs on silence', async () => {
    const stt = await fakeService();
    const tts = await fakeService();
    tts.behavior.status = 500;

    const results = await runVoiceSmoke(voiceConfig(stt.baseUrl, tts.baseUrl), OPTIONS);

    expect(results.speech).toEqual([{ ok: false, error: 'http', status: 500 }]);
    expect(results.transcription?.[0]).toMatchObject({ ok: true, audioMs: 1_000 });

    stt.behavior.status = 503;
    const again = await runVoiceSmoke(voiceConfig(stt.baseUrl, null), OPTIONS);
    expect(again.transcription).toEqual([{ ok: false, error: 'http', status: 503 }]);
  });

  it('reports an empty voice and an unreachable service', async () => {
    const tts = await fakeService();
    tts.behavior.speechChunks = 0;
    const stt = await fakeService();
    await stt.close();

    const results = await runVoiceSmoke(voiceConfig(stt.baseUrl, tts.baseUrl), OPTIONS);

    expect(results.speech).toEqual([{ ok: false, error: 'empty' }]);
    expect(results.transcription).toEqual([{ ok: false, error: 'network' }]);
  });

  it.each([
    ['without text', JSON.stringify({ texte: 'ailleurs' })],
    ['that is not JSON', 'pas du json'],
  ])(
    'reports an answer of the recognition %s as invalid, not as the network',
    async (_case, body) => {
      const server = await startLocalHttpServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(body);
      });
      try {
        const results = await runVoiceSmoke(voiceConfig(`${server.url}/v1`, null), OPTIONS);
        expect(results.transcription).toEqual([{ ok: false, error: 'invalid' }]);
        expect(formatVoiceSmokeReport(results, voiceConfig(`${server.url}/v1`, null))).toContain(
          'essai 1 : échec (réponse invalide)',
        );
      } finally {
        await server.close();
      }
    },
  );

  it('gives up on a service that takes too long', async () => {
    const tts = await fakeService();
    tts.behavior.hang = true;
    const results = await runVoiceSmoke(voiceConfig(null, tts.baseUrl), {
      timeoutMs: 50,
      runs: 1,
    });
    expect(results.speech).toEqual([{ ok: false, error: 'aborted' }]);
  });
});

describe('runVoiceSmokeViaMurphy', () => {
  async function murphy(env: Record<string, string> = {}) {
    const stt = await startFakeVoiceService({ models: [STT_MODEL] });
    const tts = await startFakeVoiceService({ models: [TTS_MODEL] });
    services.push(stt, tts);
    const { app } = await buildTestApp({
      env: {
        VOICE_STT_URL: stt.baseUrl,
        VOICE_STT_MODEL: STT_MODEL,
        VOICE_TTS_URL: tts.baseUrl,
        VOICE_TTS_VOICES: 'Serena,Aiden',
        ...env,
      },
    });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    return { stt, tts, url };
  }

  it('measures the first sound relayed by Murphy, then its transcription of it', async () => {
    const { stt, tts, url } = await murphy({ VOICE_TTS_VOICE: 'Aiden' });

    const { labels, results } = await runVoiceSmokeViaMurphy(
      { url, accessToken: TEST_TOKEN },
      OPTIONS,
    );

    expect(labels).toEqual({
      speech: { model: TTS_MODEL, voice: 'Aiden' },
      transcription: { model: STT_MODEL },
    });
    const [speech] = results.speech ?? [];
    expect(speech).toMatchObject({ ok: true, audioMs: 300 });
    if (speech?.ok !== true) throw new Error('The voice was expected to speak.');
    expect(speech.firstAudioMs).toBeLessThanOrEqual(speech.totalMs);
    expect(JSON.parse(tts.bodies[0]?.toString('utf8') ?? '')).toMatchObject({
      input: SMOKE_SENTENCE,
      voice: 'Aiden',
    });
    expect(results.transcription).toEqual([
      { ok: true, ms: expect.any(Number) as number, text: FAKE_TRANSCRIPT, audioMs: 300 },
    ]);
    expect(stt.bodies[0]?.includes('RIFF')).toBe(true);
  });

  it('reports the refusals of Murphy, a wrong access code say', async () => {
    const { url } = await murphy();

    const { labels, results } = await runVoiceSmokeViaMurphy(
      { url, accessToken: 'un-mauvais-code-d-acces' },
      OPTIONS,
    );

    expect(labels).toEqual({ speech: null, transcription: null });
    expect(results).toEqual({
      speech: [{ ok: false, error: 'http', status: 401 }],
      transcription: [{ ok: false, error: 'http', status: 401 }],
    });
  });
});

describe('formatVoiceSmokeReport', () => {
  const voice = voiceConfig('http://stt.cache.test/v1', 'http://tts.cache.test/v1');

  it('gives the first sound, the total and the transcription, in French', () => {
    const results: VoiceSmokeResults = {
      speech: [{ ok: true, firstAudioMs: 85, totalMs: 1520, audioMs: 4080 }],
      transcription: [{ ok: true, ms: 412, text: 'Bonjour.', audioMs: 4080 }],
    };
    expect(formatVoiceSmokeReport(results, voice)).toBe(
      [
        `Voix (${TTS_MODEL}, Serena) :`,
        '  essai 1 : premier son en 85 ms, 4,1 s de son en 1520 ms',
        `Reconnaissance (${STT_MODEL}) :`,
        '  essai 1 : 4,1 s de son transcrites en 412 ms : « Bonjour. »',
      ].join('\n'),
    );
  });

  it('says which service is not configured, and why a measure failed', () => {
    const results: VoiceSmokeResults = {
      speech: null,
      transcription: [
        { ok: false, error: 'http', status: 503 },
        { ok: false, error: 'aborted' },
        { ok: false, error: 'network' },
      ],
    };
    expect(formatVoiceSmokeReport(results, voiceConfig('http://stt.cache.test/v1', null))).toBe(
      [
        'Voix : non configurée (VOICE_TTS_URL vide)',
        `Reconnaissance (${STT_MODEL}) :`,
        '  essai 1 : échec (erreur HTTP 503)',
        '  essai 2 : échec (délai dépassé)',
        '  essai 3 : échec (réseau)',
      ].join('\n'),
    );
    expect(
      formatVoiceSmokeReport(
        { speech: [{ ok: false, error: 'empty' }], transcription: null },
        voiceConfig(null, 'http://tts.cache.test/v1'),
      ),
    ).toBe(
      [
        `Voix (${TTS_MODEL}, Serena) :`,
        '  essai 1 : échec (aucun son)',
        'Reconnaissance : non configurée (VOICE_STT_URL vide)',
      ].join('\n'),
    );
  });

  it('reports the failures through a Murphy that did not name its models', () => {
    const results: VoiceSmokeResults = {
      speech: [{ ok: false, error: 'http', status: 401 }],
      transcription: [{ ok: false, error: 'http', status: 401 }],
    };
    expect(formatVoiceSmokeReport(results, { speech: null, transcription: null })).toBe(
      [
        'Voix :',
        '  essai 1 : échec (erreur HTTP 401)',
        'Reconnaissance :',
        '  essai 1 : échec (erreur HTTP 401)',
      ].join('\n'),
    );
  });

  it('never shows the address of a service', () => {
    const results: VoiceSmokeResults = {
      speech: [{ ok: false, error: 'network' }],
      transcription: [{ ok: false, error: 'network' }],
    };
    expect(formatVoiceSmokeReport(results, voice)).not.toContain('cache.test');
  });
});

describe('parseVoiceSmokeOptions', () => {
  it('runs each measure once by default', () => {
    expect(parseVoiceSmokeOptions([])).toEqual({ runs: 1 });
  });

  it('reads --runs between 1 and 20', () => {
    expect(parseVoiceSmokeOptions(['--runs', '3'])).toEqual({ runs: 3 });
    expect(parseVoiceSmokeOptions(['--runs=20'])).toEqual({ runs: 20 });
  });

  it('reads --via, the address of a Murphy to measure through its routes', () => {
    expect(parseVoiceSmokeOptions(['--via', 'http://127.0.0.1:3000/'])).toEqual({
      runs: 1,
      via: 'http://127.0.0.1:3000',
    });
    expect(parseVoiceSmokeOptions(['--via=https://murphy.lan', '--runs', '2'])).toEqual({
      runs: 2,
      via: 'https://murphy.lan',
    });
  });

  it.each([
    ['--runs', '0'],
    ['--runs', '21'],
    ['--runs', 'deux'],
    ['--autre'],
    ['--via', 'pas une adresse'],
    ['--via', 'ftp://murphy.lan'],
    ['--via', 'http://moi@murphy.lan'],
    ['--via', 'http://murphy.lan/?code=1'],
  ])('refuses %j', (...args) => {
    expect(() => parseVoiceSmokeOptions(args)).toThrow(VoiceSmokeOptionsError);
  });
});

it('uses the sample rate of the fake voice, that of Qwen3-TTS', () => {
  expect(FAKE_SPEECH_SAMPLE_RATE).toBe(24_000);
});
