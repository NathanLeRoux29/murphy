import type { VoiceStatusResponse } from '@murphy/shared';
import { z } from 'zod';
import type { VoiceConfig } from '../config.js';
import { systemTimers, type Timers } from '../timers.js';
import { readResponseAtMost } from '../web/boundedBody.js';

/** How long a voice service may take to list its models: past it, the service is not ready. */
export const VOICE_CHECK_TIMEOUT_MS = 2_000;

/** How long a check serves again: the Réglages and the app's start ask often, never in a loop. */
export const VOICE_STATUS_CACHE_MS = 15_000;

/** The largest list of models read: Speaches lists every model it holds, a few KiB. */
const MAX_MODELS_BYTES = 256 * 1024;

/** Only what the check needs of `GET /v1/models`: the ids, malformed entries skipped. */
const modelsSchema = z.object({ data: z.array(z.unknown()) });
const modelSchema = z.object({ id: z.string() });

export interface VoiceAvailability {
  /** What the voice services can do now: a service slow or absent is only `ready: false`. */
  status(): Promise<VoiceStatusResponse>;
}

export interface VoiceAvailabilityOptions {
  timers?: Timers;
  /** The clock of the cache, in ms. */
  now?: () => number;
}

/**
 * Whether `model` is listed by the OpenAI API at `baseUrl` (`…/v1`). Never throws: a refused
 * connection, an error, a delay or an unreadable answer are all `false`. The address is the
 * owner's own (local or private network): no redirect is followed.
 */
async function serves(baseUrl: string, model: string, timers: Timers): Promise<boolean> {
  const timeout = new AbortController();
  const timer = timers.setTimeout(() => {
    timeout.abort();
  }, VOICE_CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}/models`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: timeout.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const bytes = await readResponseAtMost(response, MAX_MODELS_BYTES);
    if (bytes === null) return false;
    const answer = modelsSchema.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
    if (!answer.success) return false;
    return answer.data.data.some((entry) => modelSchema.safeParse(entry).data?.id === model);
  } catch {
    return false;
  } finally {
    timers.clearTimeout(timer);
  }
}

/**
 * The availability of the voice services of `config`, asked of each service by `GET /v1/models`
 * with a short delay, both at once. An answer serves again for `VOICE_STATUS_CACHE_MS`, and the
 * requests that come during a check share it.
 */
export function createVoiceAvailability(
  config: VoiceConfig,
  options: VoiceAvailabilityOptions = {},
): VoiceAvailability {
  const timers = options.timers ?? systemTimers;
  const now = options.now ?? (() => performance.now());
  let cached: { at: number; status: Promise<VoiceStatusResponse> } | undefined;

  async function check(): Promise<VoiceStatusResponse> {
    const { transcription, speech } = config;
    const [transcriptionReady, speechReady] = await Promise.all([
      transcription === null ? false : serves(transcription.url, transcription.model, timers),
      speech === null ? false : serves(speech.url, speech.model, timers),
    ]);
    return {
      transcription: { ready: transcriptionReady, model: transcription?.model ?? null },
      speech: {
        ready: speechReady,
        model: speech?.model ?? null,
        voices: speech === null ? [] : [...speech.voices],
        voice: speech?.voice ?? null,
      },
    };
  }

  return {
    status() {
      // The time of a check is that of its start: a slow check is not kept any longer.
      if (cached === undefined || now() - cached.at >= VOICE_STATUS_CACHE_MS) {
        cached = { at: now(), status: check() };
      }
      return cached.status;
    },
  };
}
