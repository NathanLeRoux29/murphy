import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  MAX_TRANSCRIPTION_BYTES,
  MAX_TRANSCRIPTION_SECONDS,
  speechRequestSchema,
  voiceSettingsSchema,
  type TranscriptionResponse,
  type VoiceSettings,
  type VoiceStatusResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { VoiceConfig } from '../config.js';
import type { Db } from '../db/client.js';
import { readJson } from '../db/json.js';
import { VOICE_KEY } from '../db/settings.js';
import { AppError, invalidRequest, unavailable } from '../errors.js';
import type { VoiceAvailability } from '../voice/availability.js';
import { inspectRecording } from '../voice/recording.js';
import { openSpeech, transcribe, VoiceServiceError } from '../voice/services.js';
import { clientGoneSignal } from './actions.js';

interface VoiceRoutesOptions {
  availability: VoiceAvailability;
  db: Db;
  voice: VoiceConfig;
}

type SpeechService = NonNullable<VoiceConfig['speech']>;

/** The recognition's delay: 2 minutes of speech take about 2 s, the first ones a model to load. */
const TRANSCRIPTION_TIMEOUT_MS = 60_000;

/** The voice's delay for its first byte: about 0.1 s, 2 s for the first sentence after a start. */
const SPEECH_TIMEOUT_MS = 30_000;

/** A recorder stopped at 2 minutes writes a little more: the margin taken past the limit. */
const DURATION_MARGIN_SECONDS = 1;

/** Recordings a minute and per address: each one keeps the recognition busy. */
const TRANSCRIPTION_RATE_LIMIT_MAX = 30;

/** Pieces read a minute and per address: a reply of a few minutes is read in a few dozen. */
const SPEECH_RATE_LIMIT_MAX = 60;

const NOT_A_RECORDING = 'Le son doit être un enregistrement M4A (AAC), Ogg ou WAV.';
const RECORDING_TOO_HEAVY = `L’enregistrement dépasse ${String(MAX_TRANSCRIPTION_BYTES / 1024 / 1024)} Mo.`;
const RECORDING_TOO_LONG = `L’enregistrement dépasse ${String(MAX_TRANSCRIPTION_SECONDS / 60)} minutes.`;
const RECORDING_EMPTY = 'L’enregistrement est vide.';
const RECORDING_UNREADABLE = 'L’enregistrement est illisible.';
const TRANSCRIPTION_UNCONFIGURED = 'La reconnaissance vocale n’est pas configurée sur le serveur.';
const TRANSCRIPTION_DOWN = 'La reconnaissance vocale ne répond pas. Réessaie dans un instant.';
const SPEECH_UNCONFIGURED = 'La voix de Murphy n’est pas configurée sur le serveur.';
const SPEECH_DOWN = 'La voix de Murphy ne répond pas. Réessaie dans un instant.';
const INVALID_TEXT = 'Le texte à lire doit compter de 1 à 600 caractères.';
const UNKNOWN_SPEECH_KEY = 'Le texte à lire ne prend que « text » et « voice ».';

/**
 * `GET /voice/speech`: the same as the body, its unknown parameters ignored: a player or a cache
 * may add its own to the address.
 */
const speechQuerySchema = z.object(speechRequestSchema.shape);

function unknownVoice(speech: SpeechService): AppError {
  return invalidRequest(`Voix inconnue : choisis parmi ${speech.voices.join(', ')}.`);
}

/** The voice as the server names it (`aiden` is `Aiden`), if it is one of its voices. */
function offeredVoice(speech: SpeechService, name: string): string | undefined {
  return speech.voices.find((voice) => voice.toLowerCase() === name.toLowerCase());
}

/** The voice chosen, or the voice by default when none is stored or it is no longer offered. */
function chosenVoice(db: Db, speech: SpeechService): string {
  const stored = db.settings.get(VOICE_KEY);
  const parsed = voiceSettingsSchema.safeParse(stored === undefined ? undefined : readJson(stored));
  return (parsed.success ? offeredVoice(speech, parsed.data.voice) : undefined) ?? speech.voice;
}

function configuredSpeech(voice: VoiceConfig): SpeechService {
  if (voice.speech === null) throw unavailable(SPEECH_UNCONFIGURED);
  return voice.speech;
}

/** A failure of a voice service, logged without its address, told in French. */
function serviceDown(request: FastifyRequest, error: unknown, message: string): AppError {
  if (!(error instanceof VoiceServiceError)) throw error;
  request.log.warn({ kind: error.kind, status: error.status }, 'voice service failed');
  return unavailable(message);
}

/**
 * The voice routes.
 * - `GET /voice`: what the voice services can do now, for the app's buttons and the Réglages.
 *   Always 200: a service slow or absent is only `ready: false`.
 * - `POST /voice/transcriptions`: the text of a recording, in French.
 * - `POST /voice/speech` (or `GET`, the same in the address): the voice reading a text, streamed.
 * - `GET`/`PUT /settings/voice`: the voice Murphy speaks with.
 */
export const voiceRoutes: FastifyPluginCallback<VoiceRoutesOptions> = (
  app,
  { availability, db, voice },
  done,
) => {
  app.get('/voice', (): Promise<VoiceStatusResponse> => availability.status());

  // The transcription in a context of its own, with its parser and its errors.
  void app.register((recordings, _options, registered) => {
    // The raw recording is read by this route alone, in memory, never written on disk: a sound
    // sent to any other route is refused (415).
    recordings.addContentTypeParser(
      /^audio\//,
      { parseAs: 'buffer', bodyLimit: MAX_TRANSCRIPTION_BYTES },
      (_request, body, parsed) => {
        parsed(null, body);
      },
    );

    // A recording too heavy, or not sent as a sound, is told in French; the rest goes to the
    // server's handler.
    recordings.setErrorHandler((error, _request, reply) => {
      const { code } = error as { code?: unknown };
      if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        return reply
          .code(413)
          .send({ error: { code: 'invalid_request', message: RECORDING_TOO_HEAVY } });
      }
      if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
        return reply
          .code(415)
          .send({ error: { code: 'invalid_request', message: NOT_A_RECORDING } });
      }
      throw error;
    });

    const transcriptionOptions = {
      // Fastify's default is 1 MiB, below 2 minutes of the phone's AAC.
      bodyLimit: MAX_TRANSCRIPTION_BYTES,
      config: { rateLimit: { max: TRANSCRIPTION_RATE_LIMIT_MAX, timeWindow: '1 minute' } },
    };

    recordings.post(
      '/voice/transcriptions',
      transcriptionOptions,
      async (request, reply): Promise<TranscriptionResponse> => {
        const transcription = voice.transcription;
        if (transcription === null) throw unavailable(TRANSCRIPTION_UNCONFIGURED);
        const body = request.body;
        // No body: empty if sent as a sound. A body read by another parser (JSON): not a sound.
        if (!Buffer.isBuffer(body)) {
          if (request.headers['content-type']?.startsWith('audio/') === true) {
            throw invalidRequest(RECORDING_EMPTY);
          }
          throw new AppError(415, 'invalid_request', NOT_A_RECORDING);
        }
        const recording = inspectRecording(body);
        if (!recording.ok) {
          if (recording.problem === 'unknown') {
            throw new AppError(415, 'invalid_request', NOT_A_RECORDING);
          }
          throw invalidRequest(
            recording.problem === 'empty' ? RECORDING_EMPTY : RECORDING_UNREADABLE,
          );
        }
        if (recording.seconds > MAX_TRANSCRIPTION_SECONDS + DURATION_MARGIN_SECONDS) {
          throw invalidRequest(RECORDING_TOO_LONG);
        }
        try {
          const text = await transcribe(
            transcription,
            { data: body, format: recording.format },
            { timeoutMs: TRANSCRIPTION_TIMEOUT_MS, signal: clientGoneSignal(reply) },
          );
          return { text };
        } catch (error) {
          throw serviceDown(request, error, TRANSCRIPTION_DOWN);
        }
      },
    );
    registered();
  });

  /**
   * The WAV of the voice, relayed as it comes: the first sound plays before the rest is made.
   * The client that leaves cuts the voice.
   */
  async function speech(
    request: FastifyRequest,
    reply: FastifyReply,
    input: unknown,
    schema: typeof speechRequestSchema | typeof speechQuerySchema,
  ) {
    const service = configuredSpeech(voice);
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      const { issues } = parsed.error;
      if (issues.some((issue) => issue.code === 'unrecognized_keys')) {
        throw invalidRequest(UNKNOWN_SPEECH_KEY);
      }
      const wrongVoice = issues.every((issue) => issue.path[0] === 'voice');
      throw wrongVoice ? unknownVoice(service) : invalidRequest(INVALID_TEXT);
    }
    const asked = parsed.data.voice;
    const speaker = asked === undefined ? chosenVoice(db, service) : offeredVoice(service, asked);
    if (speaker === undefined) throw unknownVoice(service);
    let sound: Response;
    try {
      sound = await openSpeech(
        service,
        { text: parsed.data.text, voice: speaker },
        { timeoutMs: SPEECH_TIMEOUT_MS, signal: clientGoneSignal(reply) },
      );
    } catch (error) {
      throw serviceDown(request, error, SPEECH_DOWN);
    }
    const body = sound.body;
    if (body === null) throw unavailable(SPEECH_DOWN);
    return reply
      .type('audio/wav')
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .send(Readable.fromWeb(body as NodeReadableStream<Uint8Array>));
  }

  const speechOptions = {
    config: { rateLimit: { max: SPEECH_RATE_LIMIT_MAX, timeWindow: '1 minute' } },
  };
  app.post('/voice/speech', speechOptions, (request, reply) =>
    speech(request, reply, request.body, speechRequestSchema),
  );
  // The same, the text in the address: a player that reads a sound from its address can only GET.
  app.get('/voice/speech', speechOptions, (request, reply) =>
    speech(request, reply, request.query, speechQuerySchema),
  );

  app.get('/settings/voice', (): VoiceSettings => ({
    voice: chosenVoice(db, configuredSpeech(voice)),
  }));

  app.put('/settings/voice', (request): VoiceSettings => {
    const service = configuredSpeech(voice);
    const body = voiceSettingsSchema.safeParse(request.body);
    const offered = body.success ? offeredVoice(service, body.data.voice) : undefined;
    if (offered === undefined) throw unknownVoice(service);
    db.settings.put(VOICE_KEY, JSON.stringify({ voice: offered }));
    // Returned from the store, not from the request body, like the other settings.
    return { voice: chosenVoice(db, service) };
  });

  done();
};
