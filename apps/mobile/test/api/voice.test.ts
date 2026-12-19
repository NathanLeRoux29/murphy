import { ApiError, type ApiFailure } from '../../src/api/errors';
import { createVoiceClient, speechSource, type VoiceClient } from '../../src/api/voice';
import { manualTimers, type ManualTimers } from '../timers';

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

function setup(respond: (call: Call) => Response | Promise<Response>): {
  client: VoiceClient;
  calls: Call[];
  timers: ManualTimers;
} {
  const calls: Call[] = [];
  const timers = manualTimers();
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createVoiceClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers,
  });
  return { client, calls, timers };
}

function hangUntilAborted({ init }: Call): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason as Error);
    });
  });
}

function envelope(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  return settled;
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

describe('voiceApi.transcribe', () => {
  const recording = new Uint8Array([0, 0, 0, 28, 0x66, 0x74, 0x79, 0x70]);

  it('envoie l’enregistrement M4A tel quel, et rend le texte entendu', async () => {
    const { client, calls, timers } = setup(() => json({ text: 'Ajoute du pain.' }));

    await expect(client.transcribe(recording)).resolves.toBe('Ajoute du pain.');

    expect(calls[0]?.url).toBe(`${BASE}/voice/transcriptions`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBe(recording);
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('content-type')).toBe('audio/mp4');
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.init.redirect).toBe('error');
    expect(timers.pending()).toBe(0);
  });

  it('rend un texte vide quand rien n’a été entendu', async () => {
    const { client } = setup(() => json({ text: '' }));

    await expect(client.transcribe(recording)).resolves.toBe('');
  });

  it.each([
    [400, 'invalid_request', 'L’enregistrement dépasse 2 minutes.'],
    [413, 'invalid_request', 'L’enregistrement dépasse 5 Mo.'],
    [503, 'unavailable', 'La reconnaissance vocale ne répond pas. Réessaie dans un instant.'],
  ] as const)('traduit une %i du serveur avec son message', async (status, code, message) => {
    const { client } = setup(() => envelope(status, code, message));

    await expectFailure(client.transcribe(recording), { kind: 'server', status, code, message });
  });

  it('donne invalid-response pour une réponse sans texte', async () => {
    const { client } = setup(() => json({ texte: 'non' }));

    await expectFailure(client.transcribe(recording), { kind: 'invalid-response' });
  });

  it('laisse 60 s à la transcription, et l’abandonne quand son signal est levé', async () => {
    const slow = setup(hangUntilAborted);
    const promise = slow.client.transcribe(recording);
    await Promise.resolve();
    slow.timers.advance(59_999);
    expect(await isSettled(promise)).toBe(false);
    slow.timers.advance(1);
    await expectFailure(promise, { kind: 'offline' });

    const left = setup(hangUntilAborted);
    const controller = new AbortController();
    const abandoned = left.client.transcribe(recording, controller.signal);
    await Promise.resolve();
    controller.abort();
    await expectFailure(abandoned, { kind: 'offline' });
    expect(left.calls[0]?.init.signal?.aborted).toBe(true);
    expect(left.timers.pending()).toBe(0);
  });
});

describe('voiceApi.getVoice et putVoice', () => {
  it('lit la voix choisie, GET /settings/voice', async () => {
    const { client, calls } = setup(() => json({ voice: 'Serena' }));

    await expect(client.getVoice()).resolves.toBe('Serena');
    expect(calls[0]?.url).toBe(`${BASE}/settings/voice`);
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('enregistre la voix choisie, PUT /settings/voice, et rend celle du serveur', async () => {
    const { client, calls } = setup(() => json({ voice: 'Aiden' }));

    await expect(client.putVoice('aiden')).resolves.toBe('Aiden');
    expect(calls[0]?.url).toBe(`${BASE}/settings/voice`);
    expect(calls[0]?.init.method).toBe('PUT');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ voice: 'aiden' });
  });

  it('garde le message du serveur pour une voix inconnue ou une voix non configurée', async () => {
    const unknown = setup(() =>
      envelope(400, 'invalid_request', 'Voix inconnue : choisis parmi Serena, Aiden.'),
    );
    await expectFailure(unknown.client.putVoice('Vivian'), {
      kind: 'server',
      status: 400,
      code: 'invalid_request',
      message: 'Voix inconnue : choisis parmi Serena, Aiden.',
    });

    const absent = setup(() =>
      envelope(503, 'unavailable', 'La voix de Murphy n’est pas configurée sur le serveur.'),
    );
    await expectFailure(absent.client.getVoice(), {
      kind: 'server',
      status: 503,
      code: 'unavailable',
      message: 'La voix de Murphy n’est pas configurée sur le serveur.',
    });
  });

  it('donne invalid-response pour une voix illisible', async () => {
    const { client } = setup(() => json({ voice: 'Ser ena' }));

    await expectFailure(client.getVoice(), { kind: 'invalid-response' });
  });
});

describe('speechSource', () => {
  const settings = { serverUrl: BASE, accessToken: TOKEN };

  it('donne au lecteur l’adresse du son, le texte dans l’adresse et le code dans l’en-tête', () => {
    const source = speechSource(settings, 'Il fera 12 °C & du vent ?');

    expect(source.uri).toBe(`${BASE}/voice/speech?text=Il+fera+12+%C2%B0C+%26+du+vent+%3F`);
    expect(source.uri).not.toContain(TOKEN);
    expect(source.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
  });

  it('ajoute la voix à essayer', () => {
    expect(speechSource(settings, 'Bonjour.', 'Aiden').uri).toBe(
      `${BASE}/voice/speech?text=Bonjour.&voice=Aiden`,
    );
  });
});
