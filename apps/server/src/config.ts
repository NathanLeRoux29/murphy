import {
  ACCESS_TOKEN_MIN_LENGTH,
  accessTokenProblem,
  type AccessTokenProblem,
} from '@murphy/shared';
import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const COMPLETIONS_SUFFIX = '/chat/completions';
// Node clamps larger timer delays to 1 ms.
export const MAX_TIMER_MS = 2147483647;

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
  /** Base URLs of the public weather service: the geocoding API, then the forecast API. */
  readonly weather: {
    readonly geocodingUrl: string;
    readonly forecastUrl: string;
  };
  /** Base URL of the self-hosted SearXNG instance; `null` turns web search off. */
  readonly searxngUrl: string | null;
}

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

function parseBaseUrl(raw: string): URL | string {
  const value = raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'doit être une URL http ou https';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'doit être une URL http ou https';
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

const schema = z.object({
  LLM_BASE_URL: baseUrl(normalizePath),
  LLM_API_KEY: secret,
  LLM_MODEL: requiredString.trim().min(1, 'ne doit pas être vide'),
  ACCESS_TOKEN: accessToken,
  PORT: integer(0, 65535).default(3000),
  HOST: text.default('0.0.0.0'),
  DB_PATH: text.default('./data/murphy.sqlite'),
  LLM_IDLE_TIMEOUT_MS: integer(1, MAX_TIMER_MS).default(60000),
  LOG_LEVEL: z
    .enum(LOG_LEVELS, {
      error: `doit valoir l'une de ces valeurs : ${LOG_LEVELS.join(', ')}`,
    })
    .default('info'),
  // Open-Meteo: public, without key or account. The defaults are the transformed values.
  WEATHER_GEOCODING_URL: baseUrl(trimTrailingSlashes).default(
    'https://geocoding-api.open-meteo.com/v1',
  ),
  WEATHER_FORECAST_URL: baseUrl(trimTrailingSlashes).default('https://api.open-meteo.com/v1'),
  // SearXNG hosted on the PC: no default, web search stays off without it.
  SEARXNG_URL: baseUrl(trimTrailingSlashes).optional(),
});

const OPTIONAL_VARIABLES = [
  'PORT',
  'HOST',
  'DB_PATH',
  'LLM_IDLE_TIMEOUT_MS',
  'LOG_LEVEL',
  'WEATHER_GEOCODING_URL',
  'WEATHER_FORECAST_URL',
  'SEARXNG_URL',
];

/** Names of every environment variable `loadConfig` reads. */
export const CONFIG_VARIABLES: readonly string[] = Object.keys(schema.shape);

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  // A blank optional variable counts as unset (docker compose expands `${VAR}` to "").
  const input = Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) => !(OPTIONAL_VARIABLES.includes(name) && value?.trim() === ''),
    ),
  );
  const result = schema.safeParse(input);
  if (!result.success) {
    const problems = new Map<string, string>();
    for (const issue of result.error.issues) {
      const name = String(issue.path[0]);
      if (!problems.has(name)) problems.set(name, issue.message);
    }
    const details = [...problems].map(([name, message]) => `${name} (${message})`).join(', ');
    throw new ConfigError(`Configuration invalide : ${details}`);
  }
  const values = result.data;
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
    weather: Object.freeze({
      geocodingUrl: values.WEATHER_GEOCODING_URL,
      forecastUrl: values.WEATHER_FORECAST_URL,
    }),
    searxngUrl: values.SEARXNG_URL ?? null,
  });
}
