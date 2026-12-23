import { isMcpArgvAllowed, isMcpEnvAllowed } from '@murphy/shared';

/** What `PUT /servers/:id` asks: the arguments of the command, and the variables. */
export interface ServerRequest {
  argv: string[];
  env: Record<string, string>;
}

export type ServerRequestResult =
  { ok: true; value: ServerRequest } | { ok: false; reason: 'invalid_command' | 'invalid_env' };

/** An identifier of a server, as Murphy gives them: a UUID, nothing that could be a path. */
const SERVER_ID = /^[A-Za-z0-9-]{1,64}$/;

export function isServerId(id: string): boolean {
  return SERVER_ID.test(id);
}

/**
 * The body of `PUT /servers/:id`, checked again by the runner: a list of arguments starting with
 * `npx` or `uvx` (`isMcpArgvAllowed`), and variables whose names are allowed (`isMcpEnvAllowed`).
 */
export function parseServerRequest(body: unknown): ServerRequestResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, reason: 'invalid_command' };
  }
  const { argv, env = {}, ...rest } = body as { argv?: unknown; env?: unknown };
  if (Object.keys(rest).length > 0 || !isMcpArgvAllowed(argv)) {
    return { ok: false, reason: 'invalid_command' };
  }
  if (!isMcpEnvAllowed(env)) return { ok: false, reason: 'invalid_env' };
  return { ok: true, value: { argv: [...argv], env: { ...env } } };
}
