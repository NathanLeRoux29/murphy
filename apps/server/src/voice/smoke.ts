import { parseArgs } from 'node:util';
import type { VoiceConfig } from '../config.js';

/** The sentence the voice says: about 80 characters, the size of a short spoken reply. */
export const SMOKE_SENTENCE =
  "Ton rendez-vous chez le dentiste est demain à dix heures trente, n'oublie pas.";

/** The raw PCM of Qwen3-TTS: 16 bits, mono, at 24 kHz. */
const SPEECH_SAMPLE_RATE = 24_000;

/** What the recognition hears when there is no voice to listen to: one second of silence. */
const SILENCE_SAMPLE_RATE = 16_000;

const DEFAULT_RUNS = 1;
const MAX_RUNS = 20;

type FailureKind = 'network' | 'aborted' | 'http' | 'empty' | 'invalid';

interface Failure {
  ok: false;
  error: FailureKind;
  status?: number;
}

type SpeechRun = { ok: true; firstAudioMs: number; totalMs: number; audioMs: number } | Failure;

type TranscriptionRun = { ok: true; ms: number; text: string; audioMs: number } | Failure;

/** Each measure, run after run; `null` for a service that is not configured. */
export interface VoiceSmokeResults {
  speech: SpeechRun[] | null;
  transcription: TranscriptionRun[] | null;
}

export interface VoiceSmokeOptions {
  /** The delay of each request, in ms. */
  timeoutMs: number;
  /** How many times each measure runs: the first may wait for the model to load. */
  runs: number;
}

/** An option of the command line is unknown or invalid: nothing was sent. */
export class VoiceSmokeOptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoiceSmokeOptionsError';
  }
}

const OPTIONS_USAGE = `Usage : pnpm --filter server voice:smoke [--runs 1 à ${String(MAX_RUNS)}]`;

export function parseVoiceSmokeOptions(argv: string[]): Pick<VoiceSmokeOptions, 'runs'> {
  let runs: string | undefined;
  try {
    ({
      values: { runs },
    } = parseArgs({
      args: argv[0] === '--' ? argv.slice(1) : argv,
      options: { runs: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new VoiceSmokeOptionsError(`Option inconnue ou incomplète. ${OPTIONS_USAGE}`);
  }
  if (runs === undefined) return { runs: DEFAULT_RUNS };
  const count = /^\d+$/.test(runs) ? Number(runs) : Number.NaN;
  if (!(count >= 1 && count <= MAX_RUNS)) {
    throw new VoiceSmokeOptionsError(`Nombre d'essais invalide. ${OPTIONS_USAGE}`);
  }
  return { runs: count };
}

/** 16-bit mono `pcm` at `sampleRate`, behind the 44 bytes of a WAV header. */
export function pcmToWav(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** The ms of sound in 16-bit mono PCM at `sampleRate`. */
function durationMs(bytes: number, sampleRate: number): number {
  return Math.round((bytes / 2 / sampleRate) * 1000);
}

/** Why a request failed: never its address, nor the answer. */
function failure(error: unknown, signal: AbortSignal): Failure {
  if (error instanceof HttpError) return { ok: false, error: 'http', status: error.status };
  return { ok: false, error: signal.aborted ? 'aborted' : 'network' };
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${String(status)}`);
  }
}

async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const timeout = new AbortController();
  const timer = setTimeout(() => {
    timeout.abort();
  }, ms);
  try {
    return await run(timeout.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** One spoken sentence, streamed as raw PCM: the first bytes are the first sound. */
async function speak(
  speech: NonNullable<VoiceConfig['speech']>,
  timeoutMs: number,
): Promise<{ run: SpeechRun; pcm?: Buffer }> {
  return withTimeout(timeoutMs, async (signal) => {
    const start = performance.now();
    try {
      const response = await fetch(`${speech.url}/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: speech.model,
          input: SMOKE_SENTENCE,
          voice: speech.voice,
          language: 'French',
          response_format: 'pcm',
          stream: true,
          // vLLM-Omni: the sound itself, chunk by chunk, not server-sent events.
          stream_format: 'audio',
        }),
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new HttpError(response.status);
      }
      const chunks: Buffer[] = [];
      let firstAudioMs: number | undefined;
      for await (const chunk of response.body ?? []) {
        if (chunk.byteLength === 0) continue;
        firstAudioMs ??= Math.round(performance.now() - start);
        chunks.push(Buffer.from(chunk));
      }
      const pcm = Buffer.concat(chunks);
      if (firstAudioMs === undefined || pcm.length === 0) {
        return { run: { ok: false, error: 'empty' } };
      }
      const totalMs = Math.round(performance.now() - start);
      return {
        run: {
          ok: true,
          firstAudioMs,
          totalMs,
          audioMs: durationMs(pcm.length, SPEECH_SAMPLE_RATE),
        },
        pcm,
      };
    } catch (error) {
      return { run: failure(error, signal) };
    }
  });
}

/** The transcription of `wav`, in French, as the server will ask for it. */
async function transcribe(
  transcription: NonNullable<VoiceConfig['transcription']>,
  wav: Buffer,
  audioMs: number,
  timeoutMs: number,
): Promise<TranscriptionRun> {
  return withTimeout(timeoutMs, async (signal) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'murphy-smoke.wav');
    form.append('model', transcription.model);
    form.append('language', 'fr');
    const start = performance.now();
    try {
      const response = await fetch(`${transcription.url}/audio/transcriptions`, {
        method: 'POST',
        body: form,
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new HttpError(response.status);
      }
      let answer: unknown;
      try {
        answer = await response.json();
      } catch {
        if (signal.aborted) throw signal.reason;
        return { ok: false, error: 'invalid' };
      }
      const text =
        typeof answer === 'object' && answer !== null && 'text' in answer ? answer.text : undefined;
      if (typeof text !== 'string') return { ok: false, error: 'invalid' };
      return { ok: true, ms: Math.round(performance.now() - start), text: text.trim(), audioMs };
    } catch (error) {
      return failure(error, signal);
    }
  });
}

/**
 * Measures the real voice services of `voice`, one request at a time: the voice says
 * `SMOKE_SENTENCE` (delay before the first sound, total time), then the recognition transcribes
 * what it said, or one second of silence without a voice. Never throws.
 */
export async function runVoiceSmoke(
  voice: VoiceConfig,
  options: VoiceSmokeOptions,
): Promise<VoiceSmokeResults> {
  const results: VoiceSmokeResults = {
    speech: voice.speech === null ? null : [],
    transcription: voice.transcription === null ? null : [],
  };
  for (let run = 0; run < options.runs; run += 1) {
    let sound = {
      wav: pcmToWav(Buffer.alloc(SILENCE_SAMPLE_RATE * 2), SILENCE_SAMPLE_RATE),
      audioMs: 1_000,
    };
    if (voice.speech !== null) {
      const spoken = await speak(voice.speech, options.timeoutMs);
      results.speech?.push(spoken.run);
      if (spoken.pcm !== undefined && spoken.run.ok) {
        sound = { wav: pcmToWav(spoken.pcm, SPEECH_SAMPLE_RATE), audioMs: spoken.run.audioMs };
      }
    }
    if (voice.transcription !== null) {
      results.transcription?.push(
        await transcribe(voice.transcription, sound.wav, sound.audioMs, options.timeoutMs),
      );
    }
  }
  return results;
}

const FAILURE_LABELS: Record<Exclude<FailureKind, 'http'>, string> = {
  network: 'réseau',
  invalid: 'réponse invalide',
  aborted: 'délai dépassé',
  empty: 'aucun son',
};

function failureLabel(run: Failure): string {
  if (run.error !== 'http') return FAILURE_LABELS[run.error];
  return run.status === undefined ? 'erreur HTTP' : `erreur HTTP ${String(run.status)}`;
}

/** `4,1 s`: seconds with one decimal, the French way. */
function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}

/** The report of `voice:smoke`, in French: the models, never an address. */
export function formatVoiceSmokeReport(results: VoiceSmokeResults, voice: VoiceConfig): string {
  const lines: string[] = [];
  if (results.speech === null || voice.speech === null) {
    lines.push('Voix : non configurée (VOICE_TTS_URL vide)');
  } else {
    lines.push(`Voix (${voice.speech.model}, ${voice.speech.voice}) :`);
    results.speech.forEach((run, index) => {
      const detail = run.ok
        ? `premier son en ${String(run.firstAudioMs)} ms, ${seconds(run.audioMs)} de son en ${String(run.totalMs)} ms`
        : `échec (${failureLabel(run)})`;
      lines.push(`  essai ${String(index + 1)} : ${detail}`);
    });
  }
  if (results.transcription === null || voice.transcription === null) {
    lines.push('Reconnaissance : non configurée (VOICE_STT_URL vide)');
  } else {
    lines.push(`Reconnaissance (${voice.transcription.model}) :`);
    results.transcription.forEach((run, index) => {
      const detail = run.ok
        ? `${seconds(run.audioMs)} de son transcrites en ${String(run.ms)} ms : « ${run.text} »`
        : `échec (${failureLabel(run)})`;
      lines.push(`  essai ${String(index + 1)} : ${detail}`);
    });
  }
  return lines.join('\n');
}
