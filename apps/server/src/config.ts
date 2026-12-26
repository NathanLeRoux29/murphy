import {
  ACCESS_TOKEN_MIN_LENGTH,
  accessTokenProblem,
  type AccessTokenProblem,
  MAX_VOICES,
  MCP_RUNNER_TOKEN_MIN_LENGTH,
} from '@murphy/shared';
import path from 'node:path';
import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const COMPLETIONS_SUFFIX = '/chat/completions';
// Node clamps larger timer delays to 1 ms.
export const MAX_TIMER_MS = 2147483647;

/** The base when `DB_PATH` is not set; the commands of the server read it too. */
export const DEFAULT_DB_PATH = './data/murphy.sqlite';

type LogLevel = (typeof LOG_LEVELS)[number];

export interface Config {
  readonly llm: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly model: string;
    readonly idleTimeoutMs: number;
  };
  readonly accessToken: string;
  readonly port: number;
  readonly host: string;
  readonly dbPath: string;
  readonly logLevel: LogLevel;
  /** Base URL of the self-hosted SearXNG instance; `null` turns web search off. */
  readonly searxngUrl: string | null;
  /**
   * The repository Murphy reports issues to (`proprietaire/depot`) and the fine-grained token of
   * its issues; `null` turns `report_issue` off. The token goes to GitHub only, never to a log.
   */
  readonly github: { readonly token: string; readonly repo: string } | null;
  /**
   * The OAuth client of the owner's Google account (calendar and Gmail); `null` turns Google off.
   * The secret goes to Google's token endpoint only, never to a log. `redirectUrl`: the HTTPS
   * address of the server in the Tailscale network where Google sends the browser back
   * (`GOOGLE_REDIRECT_URL`); `null` without it, and the app cannot connect Google by itself.
   */
  readonly google: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly redirectUrl: string | null;
  } | null;
  /** The voice services, each `null` when its address is unset (see `VoiceConfig`). */
  readonly voice: VoiceConfig;
  /**
   * The runner of the local MCP servers (Docker profile `mcp`) and its token; `null` without them,
   * and « Local » is not available. The token goes to the runner only, never to a log nor a reply.
   */
  readonly mcpRunner: { readonly url: string; readonly token: string } | null;
  /**
   * The folder of the APKs built on the PC and of their `latest.json` (`/apk` in Docker, mounted
   * read-only); `null` without it, and no version of the app is offered.
   */
  readonly appUpdatesDir: string | null;
}

/**
 * The voice services, apart from the server (Docker profile `voix`): each speaks the OpenAI API
 * under its `url` (`…/v1`). Without an address, the service is « non configuré ».
 */
export interface VoiceConfig {
  /** Speech recognition (Whisper, served by Speaches). */
  readonly transcription: { readonly url: string; readonly model: string } | null;
  /** The voice (Qwen3-TTS): the voices offered to the owner, and the voice by default. */
  readonly speech: {
    readonly url: string;
    readonly model: string;
    readonly voices: readonly string[];
    readonly voice: string;
  } | null;
}

/** The models and voices when only the addresses are given: those of the GPU of the design. */
const DEFAULT_TRANSCRIPTION_MODEL = 'deepdml/faster-whisper-large-v3-turbo-ct2';
const DEFAULT_SPEECH_MODEL = 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice';
const DEFAULT_VOICES = ['Serena', 'Aiden'];
const DEFAULT_VOICE = 'Serena';

/**
 * Thrown when the environment is invalid. The message names every faulty
 * variable and never contains a value.
 */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

function normalizePath(pathname: string): string {
  const trimmed = trimTrailingSlashes(pathname);
  const withoutSuffix = trimmed.endsWith(COMPLETIONS_SUFFIX)
    ? trimmed.slice(0, -COMPLETIONS_SUFFIX.length)
    : trimmed;
  return trimTrailingSlashes(withoutSuffix);
}

const HTTP_URL_PROBLEM = 'doit être une URL http ou https';
const HTTPS_URL_PROBLEM = 'doit être une URL https';

function parseBaseUrl(raw: string): URL | string {
  const value = raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return HTTP_URL_PROBLEM;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return HTTP_URL_PROBLEM;
  }
  // The URL parser silently repairs "https:///host" into "https://host".
  if (!/^https?:\/\/[^/\\]/i.test(value)) return "doit avoir un nom d'hôte";
  if (url.username !== '' || url.password !== '') return "ne doit pas contenir d'identifiants";
  if (url.search !== '' || url.hash !== '') return 'ne doit pas contenir de paramètres';
  return url;
}

// Environment values are strings or undefined, so the only type error is a missing variable.
const requiredString = z.string({ error: 'manquante' });

const text = requiredString.min(1, 'ne doit pas être vide');

const secret = text.regex(/^[^\s\p{Cc}]+$/u, "ne doit pas contenir d'espace");

/** An http(s) base URL, written back as origin + path without trailing slash. */
function baseUrl(normalize: (pathname: string) => string) {
  return text.transform((raw, ctx) => {
    const parsed = parseBaseUrl(raw);
    if (typeof parsed === 'string') {
      ctx.issues.push({ code: 'custom', message: parsed, input: raw });
      return z.NEVER;
    }
    return parsed.origin + normalize(parsed.pathname);
  });
}

/** The only path Google may send the browser back to on the server (`GET /google/callback`). */
export const GOOGLE_CALLBACK_PATH = '/google/callback';

/**
 * `GOOGLE_REDIRECT_URL`: an https address with a host name, without credentials nor parameters,
 * whose path is exactly that of the callback; or what is wrong with it.
 */
function parseGoogleRedirectUrl(raw: string): URL | string {
  const parsed = parseBaseUrl(raw);
  if (typeof parsed === 'string') return parsed === HTTP_URL_PROBLEM ? HTTPS_URL_PROBLEM : parsed;
  if (parsed.protocol !== 'https:') return HTTPS_URL_PROBLEM;
  if (parsed.pathname !== GOOGLE_CALLBACK_PATH) return `doit finir par ${GOOGLE_CALLBACK_PATH}`;
  return parsed;
}

/** `GOOGLE_REDIRECT_URL`, written back as origin + path. */
const googleRedirectUrl = text.transform((raw, ctx) => {
  const parsed = parseGoogleRedirectUrl(raw);
  if (typeof parsed === 'string') {
    ctx.issues.push({ code: 'custom', message: parsed, input: raw });
    return z.NEVER;
  }
  return parsed.origin + parsed.pathname;
});

// The rule is shared with the app (`@murphy/shared`); only the wording is the server's.
const ACCESS_TOKEN_MESSAGES: Record<AccessTokenProblem, string> = {
  empty: 'ne doit pas être vide',
  invalid_characters: 'ne doit contenir que des caractères ASCII sans espace',
  placeholder: 'doit être remplacé par un vrai code',
  too_short: `doit faire au moins ${String(ACCESS_TOKEN_MIN_LENGTH)} caractères`,
};

const accessToken = requiredString.check((ctx) => {
  const problem = accessTokenProblem(ctx.value);
  if (problem !== null) {
    ctx.issues.push({ code: 'custom', message: ACCESS_TOKEN_MESSAGES[problem], input: ctx.value });
  }
});

function integer(min: number, max: number) {
  const rule = `doit être un entier entre ${String(min)} et ${String(max)}`;
  return z
    .string({ error: 'doit être un entier' })
    .regex(/^\d{1,15}$/, rule)
    .transform(Number)
    .refine((n) => n >= min && n <= max, rule);
}

const VOICES_RULE = 'doit être une liste de voix séparées par des virgules, sans doublon';
const VOICE_RULE =
  'doit être un seul nom de voix : lettres, chiffres, _ ou -, 40 caractères au plus';
const VOICE_NAME = /^[A-Za-z0-9_-]{1,40}$/;

/** `Serena,Aiden`: names of voices, spaces around the commas ignored, no duplicate. */
const voiceList = requiredString.transform((raw, ctx) => {
  const voices = raw.split(',').map((voice) => voice.trim());
  if (!voices.every((voice) => VOICE_NAME.test(voice)) || new Set(voices).size !== voices.length) {
    ctx.issues.push({ code: 'custom', message: VOICES_RULE, input: raw });
    return z.NEVER;
  }
  // `GET /voice` gives them all, and the app refuses a longer list.
  if (voices.length > MAX_VOICES) {
    const message = `doit compter au plus ${String(MAX_VOICES)} voix`;
    ctx.issues.push({ code: 'custom', message, input: raw });
    return z.NEVER;
  }
  return voices;
});

/** A model as the voice services name it (`Systran/faster-whisper-small`): no space. */
const modelName = requiredString.trim().pipe(secret).pipe(z.string().max(200, 'est trop long'));

/** The voice services: each is off without its address. */
const voiceShape = {
  VOICE_STT_URL: baseUrl(trimTrailingSlashes).optional(),
  VOICE_STT_MODEL: modelName.optional(),
  VOICE_TTS_URL: baseUrl(trimTrailingSlashes).optional(),
  VOICE_TTS_MODEL: modelName.optional(),
  VOICE_TTS_VOICES: voiceList.optional(),
  VOICE_TTS_VOICE: text.regex(VOICE_NAME, VOICE_RULE).optional(),
};

type VoiceValues = z.output<z.ZodObject<typeof voiceShape>>;

/** `given` set without `missing`: the issue names the missing variable. */
function requireWith<T extends object>(
  values: T,
  ctx: z.RefinementCtx,
  dependents: readonly (readonly [keyof T & string, keyof T & string])[],
): void {
  for (const [given, missing] of dependents) {
    if (values[given] !== undefined && values[missing] === undefined) {
      ctx.addIssue({ code: 'custom', path: [missing], message: `manquante : va avec ${given}` });
    }
  }
}

function checkVoice(values: VoiceValues, ctx: z.RefinementCtx): void {
  requireWith(values, ctx, [
    ['VOICE_STT_MODEL', 'VOICE_STT_URL'],
    ['VOICE_TTS_MODEL', 'VOICE_TTS_URL'],
    ['VOICE_TTS_VOICES', 'VOICE_TTS_URL'],
    ['VOICE_TTS_VOICE', 'VOICE_TTS_URL'],
  ]);
  if (values.VOICE_TTS_URL === undefined) return;
  const voices = values.VOICE_TTS_VOICES ?? DEFAULT_VOICES;
  if (!voices.includes(values.VOICE_TTS_VOICE ?? DEFAULT_VOICE)) {
    ctx.addIssue({
      code: 'custom',
      path: ['VOICE_TTS_VOICE'],
      message: 'doit faire partie de VOICE_TTS_VOICES',
    });
  }
}

function toVoiceConfig(values: VoiceValues): VoiceConfig {
  return Object.freeze({
    transcription:
      values.VOICE_STT_URL === undefined
        ? null
        : Object.freeze({
            url: values.VOICE_STT_URL,
            model: values.VOICE_STT_MODEL ?? DEFAULT_TRANSCRIPTION_MODEL,
          }),
    speech:
      values.VOICE_TTS_URL === undefined
        ? null
        : Object.freeze({
            url: values.VOICE_TTS_URL,
            model: values.VOICE_TTS_MODEL ?? DEFAULT_SPEECH_MODEL,
            voices: Object.freeze(values.VOICE_TTS_VOICES ?? [...DEFAULT_VOICES]),
            voice: values.VOICE_TTS_VOICE ?? DEFAULT_VOICE,
          }),
  });
}

/** `proprietaire/depot`: a GitHub account, then a repository name, never `.` nor `..`. */
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

const schema = z
  .object({
    LLM_BASE_URL: baseUrl(normalizePath),
    LLM_API_KEY: secret,
    LLM_MODEL: requiredString.trim().min(1, 'ne doit pas être vide'),
    ACCESS_TOKEN: accessToken,
    PORT: integer(0, 65535).default(3000),
    HOST: text.default('0.0.0.0'),
    DB_PATH: text.default(DEFAULT_DB_PATH),
    LLM_IDLE_TIMEOUT_MS: integer(1, MAX_TIMER_MS).default(60000),
    LOG_LEVEL: z
      .enum(LOG_LEVELS, {
        error: `doit valoir l'une de ces valeurs : ${LOG_LEVELS.join(', ')}`,
      })
      .default('info'),
    // SearXNG hosted on the PC: no default, web search stays off without it.
    SEARXNG_URL: baseUrl(trimTrailingSlashes).optional(),
    // Both or neither: report_issue stays off without them.
    GITHUB_TOKEN: secret.optional(),
    GITHUB_REPO: text.regex(REPOSITORY, 'doit être de la forme proprietaire/depot').optional(),
    // Both or neither: the calendar stays off without them.
    GOOGLE_CLIENT_ID: secret.optional(),
    GOOGLE_CLIENT_SECRET: secret.optional(),
    // With the client only: the connection from the app is not available without it.
    GOOGLE_REDIRECT_URL: googleRedirectUrl.optional(),
    ...voiceShape,
    // Both or neither: the local MCP servers are not available without them.
    MCP_RUNNER_URL: baseUrl(trimTrailingSlashes).optional(),
    MCP_RUNNER_TOKEN: secret
      .regex(/^[\x21-\x7E]+$/, 'doit être en ASCII')
      .min(
        MCP_RUNNER_TOKEN_MIN_LENGTH,
        `doit faire au moins ${String(MCP_RUNNER_TOKEN_MIN_LENGTH)} caractères`,
      )
      .optional(),
    // The APKs of the app: no version is offered without it.
    APP_UPDATES_DIR: text
      .refine((value) => path.isAbsolute(value), 'doit être un chemin absolu')
      .optional(),
  })
  .superRefine((values, ctx) => {
    requireWith(values, ctx, [
      ['GITHUB_TOKEN', 'GITHUB_REPO'],
      ['GITHUB_REPO', 'GITHUB_TOKEN'],
      ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
      ['GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_ID'],
      ['GOOGLE_REDIRECT_URL', 'GOOGLE_CLIENT_ID'],
      ['GOOGLE_REDIRECT_URL', 'GOOGLE_CLIENT_SECRET'],
      ['MCP_RUNNER_URL', 'MCP_RUNNER_TOKEN'],
      ['MCP_RUNNER_TOKEN', 'MCP_RUNNER_URL'],
    ]);
    checkVoice(values, ctx);
  });

const voiceSchema = z.object(voiceShape).superRefine(checkVoice);

const OPTIONAL_VARIABLES = [
  'PORT',
  'HOST',
  'DB_PATH',
  'LLM_IDLE_TIMEOUT_MS',
  'LOG_LEVEL',
  'SEARXNG_URL',
  'GITHUB_TOKEN',
  'GITHUB_REPO',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URL',
  ...Object.keys(voiceShape),
  'MCP_RUNNER_URL',
  'MCP_RUNNER_TOKEN',
  'APP_UPDATES_DIR',
];

/** Names of every environment variable `loadConfig` reads. */
export const CONFIG_VARIABLES: readonly string[] = Object.keys(schema.shape);

/**
 * The values of `env` read by `target`; a blank optional variable counts as unset (docker compose
 * expands `${VAR}` to ""). Throws a `ConfigError` naming every faulty variable, never a value.
 */
function parseEnv<T>(target: z.ZodType<T>, env: NodeJS.ProcessEnv): T {
  const input = Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) => !(OPTIONAL_VARIABLES.includes(name) && value?.trim() === ''),
    ),
  );
  const result = target.safeParse(input);
  if (!result.success) {
    const problems = new Map<string, string>();
    for (const issue of result.error.issues) {
      const name = String(issue.path[0]);
      if (!problems.has(name)) problems.set(name, issue.message);
    }
    const details = [...problems].map(([name, message]) => `${name} (${message})`).join(', ');
    throw new ConfigError(`Configuration invalide : ${details}`);
  }
  return result.data;
}

/**
 * The voice services alone, for `voice:smoke`: neither the model nor the access code are needed
 * to measure them.
 */
export function loadVoiceConfig(env: NodeJS.ProcessEnv): VoiceConfig {
  return toVoiceConfig(parseEnv(voiceSchema, env));
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const values = parseEnv(schema, env);
  return Object.freeze({
    llm: Object.freeze({
      baseUrl: values.LLM_BASE_URL,
      apiKey: values.LLM_API_KEY,
      model: values.LLM_MODEL,
      idleTimeoutMs: values.LLM_IDLE_TIMEOUT_MS,
    }),
    accessToken: values.ACCESS_TOKEN,
    port: values.PORT,
    host: values.HOST,
    dbPath: values.DB_PATH,
    logLevel: values.LOG_LEVEL,
    searxngUrl: values.SEARXNG_URL ?? null,
    github:
      values.GITHUB_TOKEN === undefined || values.GITHUB_REPO === undefined
        ? null
        : Object.freeze({ token: values.GITHUB_TOKEN, repo: values.GITHUB_REPO }),
    google:
      values.GOOGLE_CLIENT_ID === undefined || values.GOOGLE_CLIENT_SECRET === undefined
        ? null
        : Object.freeze({
            clientId: values.GOOGLE_CLIENT_ID,
            clientSecret: values.GOOGLE_CLIENT_SECRET,
            redirectUrl: values.GOOGLE_REDIRECT_URL ?? null,
          }),
    voice: toVoiceConfig(values),
    mcpRunner:
      values.MCP_RUNNER_URL === undefined || values.MCP_RUNNER_TOKEN === undefined
        ? null
        : Object.freeze({ url: values.MCP_RUNNER_URL, token: values.MCP_RUNNER_TOKEN }),
    appUpdatesDir: values.APP_UPDATES_DIR ?? null,
  });
}
