import { MAX_TRANSCRIPT_CHARS } from '@murphy/shared';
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
  /** A voice: how long its stream may go without a byte before it is cut and the sound ended. */
  idleTimeoutMs?: number;
}

/** A voice that sends nothing for this long froze: its sound ends there. */
const SPEECH_IDLE_TIMEOUT_MS = 20_000;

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

/** The text cut to `max` characters, never inside a surrogate pair. */
function atMost(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = /[\ud800-\udbff]/u.test(text.charAt(max - 1)) ? max - 1 : max;
  return text.slice(0, cut);
}

/**
 * The stream of `body`, cut (`stop`) and ended without error when no byte came for `idleMs`: a
 * voice frozen in the middle of its sound never holds the response open. Another failure of the
 * voice stays an error.
 */
function endedWhenIdle(
  body: ReadableStream<Uint8Array>,
  idleMs: number,
  timers: Timers,
  stop: () => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let idle = false;
  let timer: unknown;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      timer = timers.setTimeout(() => {
        idle = true;
        stop();
      }, idleMs);
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        if (idle) controller.close();
        else controller.error(error);
      } finally {
        timers.clearTimeout(timer);
      }
    },
    cancel(reason) {
      timers.clearTimeout(timer);
      stop();
      return reader.cancel(reason);
    },
  });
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
    return atMost(parsed.data.text.trim(), MAX_TRANSCRIPT_CHARS);
  });
}

/**
 * The voice reading `text` (vLLM-Omni, `POST /audio/speech`), as a WAV streamed while it is made:
 * 16-bit mono PCM at 24 kHz, behind a header whose sizes are unknown (0xFFFFFFFF). The delay is
 * that of the first byte; then the sound streams until its end, until the client leaves, or until
 * the voice sends nothing for `idleTimeoutMs` (20 s): the sound then ends where it stopped.
 */
export function openSpeech(
  service: SpeechService,
  input: { text: string; voice: string },
  options: RequestOptions,
): Promise<Response> {
  const frozen = new AbortController();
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
      signal: AbortSignal.any([signal, frozen.signal]),
    });
    if (!response.ok) throw await refused(response);
    if (
      response.body === null ||
      response.headers.get('content-type')?.startsWith('audio/') !== true
    ) {
      await response.body?.cancel();
      throw new VoiceServiceError('invalid');
    }
    const body = endedWhenIdle(
      response.body,
      options.idleTimeoutMs ?? SPEECH_IDLE_TIMEOUT_MS,
      options.timers ?? systemTimers,
      () => {
        frozen.abort();
      },
    );
    return new Response(body, { status: response.status, headers: response.headers });
  });
}
