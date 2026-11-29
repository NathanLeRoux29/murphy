import {
  ACCESS_TOKEN_MIN_LENGTH,
  accessTokenProblem,
  type AccessTokenProblem,
} from '@murphy/shared';

import type { Settings } from '../api/client';

export type Validation = { ok: true; value: string } | { ok: false; message: string };

const URL_MESSAGES = {
  empty: "Indique l'adresse du serveur.",
  scheme: "L'adresse doit commencer par http:// ou https://.",
  host: "L'adresse doit contenir le nom ou l'adresse IP du serveur.",
  invalid: "Cette adresse n'est pas valide.",
  credentials: "L'adresse ne doit pas contenir d'identifiants.",
  params: "L'adresse ne doit pas contenir de paramètres (« ? » ou « # »).",
} as const;

// The rule is shared with the server (`@murphy/shared`); only the wording is the app's.
const ACCESS_TOKEN_MESSAGES: Record<AccessTokenProblem, string> = {
  empty: "Indique le code d'accès.",
  invalid_characters:
    "Le code d'accès ne doit contenir que des lettres sans accent, des chiffres et des signes, sans espace.",
  placeholder: "Le code d'accès ne doit pas commencer par « remplace-moi ».",
  too_short: `Le code d'accès doit faire au moins ${String(ACCESS_TOKEN_MIN_LENGTH)} caractères.`,
};

function failure(message: string): Validation {
  return { ok: false, message };
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

/**
 * Checks the server address typed in the Settings: an http(s) URL without credentials nor
 * parameters. The value is the origin followed by the path, without trailing slashes, so that
 * routes can be appended to it (`base + '/health'`).
 */
export function validateServerUrl(raw: string): Validation {
  const value = raw.trim();
  if (value === '') return failure(URL_MESSAGES.empty);
  if (!/^https?:/i.test(value)) return failure(URL_MESSAGES.scheme);
  // The URL parser silently repairs "http:///host" into "http://host".
  if (!/^https?:\/\/[^/\\]/i.test(value)) return failure(URL_MESSAGES.host);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return failure(URL_MESSAGES.invalid);
  }
  if (url.username !== '' || url.password !== '') return failure(URL_MESSAGES.credentials);
  // An empty "?" or "#" leaves `search` and `hash` empty: the raw text is checked instead.
  if (/[?#]/.test(value)) return failure(URL_MESSAGES.params);
  return { ok: true, value: url.origin + trimTrailingSlashes(url.pathname) };
}

/** Checks the access code with the server's rules. The message never contains the code. */
export function validateAccessToken(raw: string): Validation {
  const value = raw.trim();
  const problem = accessTokenProblem(value);
  return problem === null ? { ok: true, value } : failure(ACCESS_TOKEN_MESSAGES[problem]);
}

/** Checks both fields of the Settings form and reports the first problem, the address first. */
export function validateSettings(
  raw: Settings,
): { ok: true; value: Settings } | { ok: false; message: string } {
  const serverUrl = validateServerUrl(raw.serverUrl);
  if (!serverUrl.ok) return serverUrl;
  const accessToken = validateAccessToken(raw.accessToken);
  if (!accessToken.ok) return accessToken;
  return { ok: true, value: { serverUrl: serverUrl.value, accessToken: accessToken.value } };
}
