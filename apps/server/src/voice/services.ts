import { z } from 'zod';
import type { VoiceConfig } from '../config.js';
import { systemTimers, type Timers } from '../timers.js';
import { readResponseAtMost } from '../web/boundedBody.js';
import type { RecordingFormat } from './recording.js';

/**
 * Why a voice service gave nothing: `unreachable` (no answer at all), `timeout` (past its delay),
 * `refused` (an HTTP error, `status`), `invalid` (an answer that is not what was asked),
 * `aborted` (the client left first).
 */
export type VoiceServiceFailure = 'unreachable' | 'timeout' | 'refused' | 'invalid' | 'aborted';

export class VoiceServiceError extends Error {
  constructor(
    readonly kind: VoiceServiceFailure,
    readonly status?: number,
  ) {
    super(
      status === undefined ? `voice service: ${kind}` : `voice service: HTTP ${String(status)}`,
    );
    this.name = 'VoiceServiceError';
  }
}

type TranscriptionService = NonNullable<VoiceConfig['transcription']>;
type SpeechService = Pick<NonNullable<VoiceConfig['speech']>, 'url' | 'model'>;

interface RequestOptions {
  /** The delay of the answer: the whole text for a transcription, the first byte for a voice. */
  timeoutMs: number;
  /** Aborted when the client of Murphy leaves: the request to the service is cut. */
  signal?: AbortSignal;
  timers?: Timers;
}

/** The largest answer of the recognition read: 2 minutes of speech are about 2 KB of text. */
const MAX_TRANSCRIPTION_ANSWER_BYTES = 256 * 1024;

const transcriptionAnswerSchema = z.object({ text: z.string() });

/** The name and the type of a recording, as the recognition reads them. */
const RECORDING_FILES: Record<RecordingFormat, { name: string; type: string }> = {
  m4a: { name: 'enregistrement.m4a', type: 'audio/mp4' },
  ogg: { name: 'enregistrement.ogg', type: 'audio/ogg' },
  wav: { name: 'enregistrement.wav', type: 'audio/wav' },
};

/**
 * Runs `request` with its own delay and the client's signal: the delay ends when `request`
 * returns, so that a voice may stream for as long as its sound lasts. A failure is always a
 * `VoiceServiceError`.
 */
async function guarded<T>(
  options: RequestOptions,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timers = options.timers ?? systemTimers;
  const delay = new AbortController();
  const timer = timers.setTimeout(() => {
    delay.abort();
  }, options.timeoutMs);
  const signals = options.signal === undefined ? [delay.signal] : [delay.signal, options.signal];
  try {
    return await request(AbortSignal.any(signals));
  } catch (error) {
    if (error instanceof VoiceServiceError) throw error;
    if (options.signal?.aborted === true) throw new VoiceServiceError('aborted');
    if (delay.signal.aborted) throw new VoiceServiceError('timeout');
    throw new VoiceServiceError('unreachable');
  } finally {
    timers.clearTimeout(timer);
  }
}

async function refused(response: Response): Promise<VoiceServiceError> {
  await response.body?.cancel();
  return new VoiceServiceError('refused', response.status);
}

/**
 * The text of a recording, in French, by the recognition (Speaches, `POST /audio/transcriptions`).
 * The recording is sent from memory, never written on the disk of Murphy.
 */
export function transcribe(
  service: TranscriptionService,
  recording: { data: Buffer; format: RecordingFormat },
  options: RequestOptions,
): Promise<string> {
  return guarded(options, async (signal) => {
    const file = RECORDING_FILES[recording.format];
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(recording.data)], { type: file.type }), file.name);
    form.append('model', service.model);
    form.append('language', 'fr');
    form.append('response_format', 'json');
    const response = await fetch(`${service.url}/audio/transcriptions`, {
      method: 'POST',
      body: form,
      redirect: 'error',
      signal,
    });
    if (!response.ok) throw await refused(response);
    const bytes = await readResponseAtMost(response, MAX_TRANSCRIPTION_ANSWER_BYTES);
    if (bytes === null) throw new VoiceServiceError('invalid');
    let answer: unknown;
    try {
      answer = JSON.parse(Buffer.from(bytes).toString('utf8'));
    } catch {
      throw new VoiceServiceError('invalid');
    }
    const parsed = transcriptionAnswerSchema.safeParse(answer);
    if (!parsed.success) throw new VoiceServiceError('invalid');
    return parsed.data.text.trim();
  });
}

/**
 * The voice reading `text` (vLLM-Omni, `POST /audio/speech`), as a WAV streamed while it is made:
 * 16-bit mono PCM at 24 kHz, behind a header whose sizes are unknown (0xFFFFFFFF). The delay is
 * that of the first byte; then the sound streams until its end, or until the client leaves.
 */
export function openSpeech(
  service: SpeechService,
  input: { text: string; voice: string },
  options: RequestOptions,
): Promise<Response> {
  return guarded(options, async (signal) => {
    const response = await fetch(`${service.url}/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: service.model,
        input: input.text,
        voice: input.voice,
        language: 'French',
        response_format: 'wav',
        stream: true,
        // vLLM-Omni: the sound itself, chunk by chunk, not server-sent events.
        stream_format: 'audio',
      }),
      redirect: 'error',
      signal,
    });
    if (!response.ok) throw await refused(response);
    if (response.headers.get('content-type')?.startsWith('audio/') !== true) {
      await response.body?.cancel();
      throw new VoiceServiceError('invalid');
    }
    return response;
  });
}
