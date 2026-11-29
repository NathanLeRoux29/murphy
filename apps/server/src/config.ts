import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const COMPLETIONS_SUFFIX = '/chat/completions';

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

function normalizeBaseUrl(value: string): string {
  const trimmed = trimTrailingSlashes(value);
  const withoutSuffix = trimmed.endsWith(COMPLETIONS_SUFFIX)
    ? trimmed.slice(0, -COMPLETIONS_SUFFIX.length)
    : trimmed;
  return trimTrailingSlashes(withoutSuffix);
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

const text = z
  .string({ error: (issue) => (issue.input === undefined ? 'manquante' : 'doit être du texte') })
  .min(1, 'ne doit pas être vide');

function integer(min: number, max: number | undefined, rule: string) {
  return z
    .string({ error: 'doit être un entier' })
    .regex(/^\d{1,15}$/, rule)
    .transform(Number)
    .refine((n) => n >= min && (max === undefined || n <= max), rule);
}

const schema = z.object({
  LLM_BASE_URL: text
    .refine(isHttpUrl, 'doit être une URL http ou https')
    .transform(normalizeBaseUrl),
  LLM_API_KEY: text,
  LLM_MODEL: text,
  ACCESS_TOKEN: text.min(16, 'doit faire au moins 16 caractères'),
  PORT: integer(0, 65535, 'doit être un entier entre 0 et 65535').default(3000),
  HOST: text.default('0.0.0.0'),
  DB_PATH: text.default('./data/murphy.sqlite'),
  LLM_IDLE_TIMEOUT_MS: integer(1, undefined, 'doit être un entier positif').default(60000),
  LOG_LEVEL: z.enum(LOG_LEVELS, { error: `doit valoir ${LOG_LEVELS.join(', ')}` }).default('info'),
});

/** Names of every environment variable `loadConfig` reads. */
export const CONFIG_VARIABLES: readonly string[] = Object.keys(schema.shape);

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = schema.safeParse(env);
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
  });
}
