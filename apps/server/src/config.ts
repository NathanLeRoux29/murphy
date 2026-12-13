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
   * The OAuth client (« Application de bureau ») of the owner's Google Calendar; `null` turns the
   * calendar off. The secret goes to Google's token endpoint only, never to a log.
   */
  readonly google: { readonly clientId: string; readonly clientSecret: string } | null;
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
  })
  .superRefine((values, ctx) => {
    const pairs = [
      ['GITHUB_TOKEN', 'GITHUB_REPO'],
      ['GITHUB_REPO', 'GITHUB_TOKEN'],
      ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
      ['GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_ID'],
    ] as const;
    for (const [given, missing] of pairs) {
      if (values[given] !== undefined && values[missing] === undefined) {
        ctx.addIssue({ code: 'custom', path: [missing], message: `manquante : va avec ${given}` });
      }
    }
  });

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
          }),
  });
}
