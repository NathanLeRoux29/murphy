import { afterEach, describe, expect, it } from 'vitest';
import { FAKE_TRANSCRIPT, startFakeVoiceService } from '../../test/fakeVoice.js';
import { startLocalHttpServer, type LocalHttpServer } from '../../test/httpServer.js';
import { m4a } from '../../test/recordings.js';
import { openSpeech, transcribe, VoiceServiceError } from './services.js';

const STT = { model: 'Systran/faster-whisper-small' };
const TTS = { model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice' };

const servers: LocalHttpServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function fake(behavior?: Parameters<typeof startFakeVoiceService>[0]) {
  const service = await startFakeVoiceService(behavior);
  servers.push(service);
  return service;
}

async function failure(promise: Promise<unknown>): Promise<VoiceServiceError> {
  const error: unknown = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(VoiceServiceError);
  return error as VoiceServiceError;
}

/** The parts of a multipart body, by name: the text of each, the file name and type of a file. */
function formParts(body: Buffer): Map<string, string> {
  const text = body.toString('latin1');
  const parts = new Map<string, string>();
  for (const match of text.matchAll(
    /name="([^"]+)"(?:; filename="([^"]+)")?\r\n(?:Content-Type: ([^\r]+)\r\n)?\r\n([^\r]*)/g,
  )) {
    const [, name = '', filename, type, value = ''] = match;
    parts.set(name, filename === undefined ? value : `${filename} ${type ?? ''}`);
  }
  return parts;
}

describe('transcribe', () => {
  it('sends the recording, the model and the French language, and gives the text', async () => {
    const service = await fake();
    const recording = m4a({ seconds: 2 });

    const text = await transcribe(
      { url: service.baseUrl, ...STT },
      { data: recording, format: 'm4a' },
      { timeoutMs: 5_000 },
    );

    expect(text).toBe(FAKE_TRANSCRIPT);
    const body = service.bodies[0] ?? Buffer.alloc(0);
    expect(service.requests[0]?.path).toBe('/v1/audio/transcriptions');
    const parts = formParts(body);
    expect(parts.get('model')).toBe(STT.model);
    expect(parts.get('language')).toBe('fr');
    expect(parts.get('response_format')).toBe('json');
    expect(parts.get('file')).toBe('enregistrement.m4a audio/mp4');
    expect(body.includes(recording)).toBe(true);
  });

  it('names an Ogg and a WAV recording by their own type', async () => {
    const service = await fake();
    for (const format of ['ogg', 'wav'] as const) {
      await transcribe(
        { url: service.baseUrl, ...STT },
        { data: Buffer.from('son'), format },
        { timeoutMs: 5_000 },
      );
    }
    expect(formParts(service.bodies[0] ?? Buffer.alloc(0)).get('file')).toBe(
      'enregistrement.ogg audio/ogg',
    );
    expect(formParts(service.bodies[1] ?? Buffer.alloc(0)).get('file')).toBe(
      'enregistrement.wav audio/wav',
    );
  });

  it('trims the text heard', async () => {
    const server = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: '  Bonjour.  ', logprobs: null }));
    });
    servers.push(server);
    expect(
      await transcribe(
        { url: server.url, ...STT },
        { data: Buffer.from('son'), format: 'wav' },
        { timeoutMs: 5_000 },
      ),
    ).toBe('Bonjour.');
  });

  it('fails as `refused` on an error of the service', async () => {
    const service = await fake({ status: 500 });
    const error = await failure(
      transcribe(
        { url: service.baseUrl, ...STT },
        { data: Buffer.from('son'), format: 'wav' },
        { timeoutMs: 5_000 },
      ),
    );
    expect(error.kind).toBe('refused');
    expect(error.status).toBe(500);
  });

  it('fails as `invalid` on an answer without text, or not JSON', async () => {
    for (const answer of ['{"texte":"non"}', 'pas du JSON']) {
      const server = await startLocalHttpServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(answer);
      });
      servers.push(server);
      const error = await failure(
        transcribe(
          { url: server.url, ...STT },
          { data: Buffer.from('son'), format: 'wav' },
          { timeoutMs: 5_000 },
        ),
      );
      expect(error.kind).toBe('invalid');
    }
  });

  it('fails as `unreachable` when nothing listens, and `timeout` past its delay', async () => {
    const closed = await fake();
    const url = closed.baseUrl;
    await closed.close();
    expect(
      (
        await failure(
          transcribe(
            { url, ...STT },
            { data: Buffer.from('son'), format: 'wav' },
            {
              timeoutMs: 5_000,
            },
          ),
        )
      ).kind,
    ).toBe('unreachable');

    const slow = await fake({ hang: true });
    expect(
      (
        await failure(
          transcribe(
            { url: slow.baseUrl, ...STT },
            { data: Buffer.from('son'), format: 'wav' },
            { timeoutMs: 50 },
          ),
        )
      ).kind,
    ).toBe('timeout');
  });

  it('gives up as `aborted` when the client leaves, and cuts the request', async () => {
    const slow = await fake({ hang: true });
    const client = new AbortController();
    const pending = transcribe(
      { url: slow.baseUrl, ...STT },
      { data: Buffer.from('son'), format: 'wav' },
      { timeoutMs: 5_000, signal: client.signal },
    );
    await expect.poll(() => slow.bodies.length).toBe(1);
    client.abort();
    expect((await failure(pending)).kind).toBe('aborted');
    await expect.poll(() => slow.requests[0]?.closed).toBe(true);
  });
});

describe('openSpeech', () => {
  it('asks for a WAV streamed in the voice, in French, and gives its stream', async () => {
    const service = await fake({ speechChunks: 2, speechChunkBytes: 10 });

    const response = await openSpeech(
      { url: service.baseUrl, ...TTS },
      { text: 'Bonjour.', voice: 'Aiden' },
      { timeoutMs: 5_000 },
    );

    expect(response.headers.get('content-type')).toBe('audio/wav');
    expect(Buffer.from(await response.arrayBuffer())).toHaveLength(44 + 20);
    expect(service.requests[0]?.path).toBe('/v1/audio/speech');
    expect(JSON.parse(service.bodies[0]?.toString('utf8') ?? '')).toEqual({
      model: TTS.model,
      input: 'Bonjour.',
      voice: 'Aiden',
      language: 'French',
      response_format: 'wav',
      stream: true,
      stream_format: 'audio',
    });
  });

  it('fails as `refused` on an error of the voice, before any sound', async () => {
    const service = await fake({ status: 400 });
    const error = await failure(
      openSpeech(
        { url: service.baseUrl, ...TTS },
        { text: 'Oui.', voice: 'Serena' },
        {
          timeoutMs: 5_000,
        },
      ),
    );
    expect(error.kind).toBe('refused');
    expect(error.status).toBe(400);
  });

  it('fails as `invalid` on an answer that is not a sound', async () => {
    const server = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    servers.push(server);
    const error = await failure(
      openSpeech(
        { url: server.url, ...TTS },
        { text: 'Oui.', voice: 'Serena' },
        {
          timeoutMs: 5_000,
        },
      ),
    );
    expect(error.kind).toBe('invalid');
  });

  it('waits its delay for the first byte only, then streams as long as the sound lasts', async () => {
    const slow = await fake({ hang: true });
    expect(
      (
        await failure(
          openSpeech(
            { url: slow.baseUrl, ...TTS },
            { text: 'Oui.', voice: 'Serena' },
            {
              timeoutMs: 50,
            },
          ),
        )
      ).kind,
    ).toBe('timeout');

    const long = await fake({ speechChunks: 4, speechChunkBytes: 10, speechChunkGapMs: 40 });
    const response = await openSpeech(
      { url: long.baseUrl, ...TTS },
      { text: 'Oui.', voice: 'Serena' },
      { timeoutMs: 60 },
    );
    expect(Buffer.from(await response.arrayBuffer())).toHaveLength(44 + 40);
  });

  it('ends the sound and cuts the voice when it stops sending in the middle of its stream', async () => {
    const frozen = await fake({ speechChunks: 3, speechChunkBytes: 10, speechChunkGapMs: 60_000 });
    const response = await openSpeech(
      { url: frozen.baseUrl, ...TTS },
      { text: 'Oui.', voice: 'Serena' },
      { timeoutMs: 5_000, idleTimeoutMs: 100 },
    );
    // The header and the first chunk came, then nothing: the sound ends there, without error.
    expect(Buffer.from(await response.arrayBuffer())).toHaveLength(44 + 10);
    await expect.poll(() => frozen.requests[0]?.closed).toBe(true);
  });

  it('keeps streaming a voice that sends within its idle delay', async () => {
    const slow = await fake({ speechChunks: 4, speechChunkBytes: 10, speechChunkGapMs: 30 });
    const response = await openSpeech(
      { url: slow.baseUrl, ...TTS },
      { text: 'Oui.', voice: 'Serena' },
      { timeoutMs: 5_000, idleTimeoutMs: 500 },
    );
    expect(Buffer.from(await response.arrayBuffer())).toHaveLength(44 + 40);
  });

  it('cuts the voice when the client leaves, even while the sound streams', async () => {
    const service = await fake({ speechChunks: 100, speechChunkBytes: 10, speechChunkGapMs: 20 });
    const client = new AbortController();
    const response = await openSpeech(
      { url: service.baseUrl, ...TTS },
      { text: 'Oui.', voice: 'Serena' },
      { timeoutMs: 5_000, signal: client.signal },
    );
    const reader = response.body?.getReader();
    await reader?.read();
    client.abort();
    await expect.poll(() => service.requests[0]?.closed).toBe(true);
  });
});
