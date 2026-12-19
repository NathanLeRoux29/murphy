import type { IncomingMessage, ServerResponse } from 'node:http';
import { startLocalHttpServer, type LocalHttpServer } from './httpServer.js';

/** The text the fake recognition gives for any sound. */
export const FAKE_TRANSCRIPT = 'Ajoute du pain à la liste de courses.';

/** The rate of the fake voice's PCM: that of Qwen3-TTS (16 bits, mono). */
export const FAKE_SPEECH_SAMPLE_RATE = 24_000;

/** How the fake service behaves, changed at will by the test. */
export interface FakeVoiceBehavior {
  /** The models `GET /v1/models` lists. */
  models: string[];
  /** The status of every answer: 200 by default. */
  status: number;
  /** Never answers: the client's delay is what ends the request. */
  hang: boolean;
  /** The text the recognition gives: `FAKE_TRANSCRIPT` by default. */
  transcript: string;
  /** The chunks of PCM the voice streams, each `speechChunkBytes` of silence, apart by `speechChunkGapMs`. */
  speechChunks: number;
  speechChunkBytes: number;
  speechChunkGapMs: number;
}

export interface FakeVoiceService extends LocalHttpServer {
  /** The base of its OpenAI API, `http://127.0.0.1:<port>/v1`, as `VOICE_*_URL` takes it. */
  baseUrl: string;
  behavior: FakeVoiceBehavior;
  /** The bodies of the POST requests, in order. */
  bodies: Buffer[];
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The header of a WAV streamed by the voice: 16-bit mono PCM, its sizes unknown (0xFFFFFFFF). */
function streamedWavHeader(): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(0xffffffff, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(FAKE_SPEECH_SAMPLE_RATE, 24);
  header.writeUInt32LE(FAKE_SPEECH_SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(0xffffffff, 40);
  return header;
}

/** The format the request asks for, `wav` or else raw PCM, as vLLM-Omni streams them. */
function asksForWav(body: Buffer): boolean {
  try {
    return (
      (JSON.parse(body.toString('utf8')) as { response_format?: unknown }).response_format === 'wav'
    );
  } catch {
    return false;
  }
}

function streamSilence(res: ServerResponse, behavior: FakeVoiceBehavior, wav: boolean): void {
  res.writeHead(200, { 'content-type': wav ? 'audio/wav' : 'audio/pcm' });
  if (wav) res.write(streamedWavHeader());
  let sent = 0;
  const next = (): void => {
    if (res.destroyed) return;
    if (sent === behavior.speechChunks) {
      res.end();
      return;
    }
    sent += 1;
    res.write(Buffer.alloc(behavior.speechChunkBytes));
    setTimeout(next, behavior.speechChunkGapMs);
  };
  next();
}

/**
 * A fake voice service on a free local port, for the tests and the e2e server: never Whisper nor
 * Qwen3-TTS. It speaks the part of the OpenAI API Murphy uses: `GET /v1/models`, `POST
 * /v1/audio/transcriptions` (`FAKE_TRANSCRIPT` by default) and `POST /v1/audio/speech` (a short
 * silence in raw PCM, or in a WAV of unknown size when asked for `wav`, streamed in chunks).
 * Plain code, without vitest.
 */
export async function startFakeVoiceService(
  behavior: Partial<FakeVoiceBehavior> = {},
): Promise<FakeVoiceService> {
  const state: FakeVoiceBehavior = {
    models: [],
    status: 200,
    hang: false,
    transcript: FAKE_TRANSCRIPT,
    speechChunks: 3,
    speechChunkBytes: 4_800,
    speechChunkGapMs: 5,
    ...behavior,
  };
  const bodies: Buffer[] = [];
  const server = await startLocalHttpServer((req, res) => {
    void (async () => {
      const body = req.method === 'POST' ? await readBody(req) : Buffer.alloc(0);
      if (req.method === 'POST') bodies.push(body);
      if (state.hang) return;
      if (state.status !== 200) {
        json(res, state.status, { error: { message: 'Service en panne.' } });
        return;
      }
      const path = (req.url ?? '/').split('?')[0];
      if (req.method === 'GET' && path === '/v1/models') {
        json(res, 200, {
          object: 'list',
          data: state.models.map((id) => ({ id, object: 'model' })),
        });
      } else if (req.method === 'POST' && path === '/v1/audio/transcriptions') {
        json(res, 200, { text: state.transcript });
      } else if (req.method === 'POST' && path === '/v1/audio/speech') {
        streamSilence(res, state, asksForWav(body));
      } else {
        json(res, 404, { error: { message: 'Inconnu.' } });
      }
    })();
  });
  return { ...server, baseUrl: `${server.url}/v1`, behavior: state, bodies };
}
