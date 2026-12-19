import { ApiError, type ApiFailure } from '../../src/api/errors';
import { createVoiceClient, type VoiceClient } from '../../src/api/voice';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';

const READY = {
  transcription: { ready: true, model: 'deepdml/faster-whisper-large-v3-turbo-ct2' },
  speech: {
    ready: true,
    model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice',
    voices: ['Serena', 'Aiden'],
    voice: 'Serena',
  },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response): { client: VoiceClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createVoiceClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers: manualTimers(),
  });
  return { client, calls };
}

async function expectFailure(promise: Promise<unknown>, failure: ApiFailure): Promise<void> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('la promesse aurait dû échouer');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).failure).toEqual(failure);
  expect(String(error)).not.toContain(TOKEN);
}

describe('voiceApi.status', () => {
  it('lit GET /voice avec le code d’accès, et rend l’état des services vocaux', async () => {
    const { client, calls } = setup(() => json(READY));

    await expect(client.status()).resolves.toEqual(READY);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/voice`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.redirect).toBe('error');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('rend l’état d’un serveur sans services vocaux', async () => {
    const unconfigured = {
      transcription: { ready: false, model: null },
      speech: { ready: false, model: null, voices: [], voice: null },
    };
    const { client } = setup(() => json(unconfigured));

    await expect(client.status()).resolves.toEqual(unconfigured);
  });

  it('donne invalid-response pour une réponse non conforme au contrat', async () => {
    const { client } = setup(() => json({ transcription: { ready: 'oui' } }));

    await expectFailure(client.status(), { kind: 'invalid-response' });
  });

  it('donne offline pour une erreur réseau', async () => {
    const { client } = setup(() => {
      throw new TypeError('Network request failed');
    });

    await expectFailure(client.status(), { kind: 'offline' });
  });
});
