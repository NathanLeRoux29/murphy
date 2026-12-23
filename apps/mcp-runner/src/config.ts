import { MCP_RUNNER_TOKEN_MIN_LENGTH } from '@murphy/shared';

export interface RunnerConfig {
  /** The token Murphy sends: never in a log, never in the environment of a server. */
  token: string;
  host: string;
  port: number;
}

/** Visible ASCII characters, no space. */
const TOKEN = /^[\x21-\x7E]+$/;

/**
 * The configuration of the runner, from its environment: `MCP_RUNNER_TOKEN` (32 characters at
 * least), `HOST` and `PORT` (0.0.0.0 and 8090 by default). Throws naming every faulty variable,
 * never its value.
 */
export function loadRunnerConfig(env: Readonly<Record<string, string | undefined>>): RunnerConfig {
  const problems: string[] = [];
  const token = env['MCP_RUNNER_TOKEN'] ?? '';
  if (token.length < MCP_RUNNER_TOKEN_MIN_LENGTH || !TOKEN.test(token)) {
    problems.push(
      `MCP_RUNNER_TOKEN (doit faire au moins ${String(MCP_RUNNER_TOKEN_MIN_LENGTH)} caractères ASCII sans espace)`,
    );
  }
  const rawPort = env['PORT'] ?? '8090';
  const port = /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : Number.NaN;
  if (!(port >= 0 && port <= 65535)) problems.push('PORT (doit être un entier entre 0 et 65535)');
  if (problems.length > 0) throw new Error(`Configuration invalide : ${problems.join(', ')}`);
  return { token, host: env['HOST'] ?? '0.0.0.0', port };
}
