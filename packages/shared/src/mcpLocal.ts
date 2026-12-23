/**
 * The command of a local MCP server, and its variables: what Murphy accepts before it asks the
 * runner, and what the runner checks again by itself. Neither is the frontier of security: `npx`
 * and `uvx` run a third party's code, the container, the user of each server and its limits
 * protect. These rules keep the use predictable and the errors clear.
 */

/** The most arguments of a command, `npx` or `uvx` included. */
export const MAX_MCP_ARGS = 20;

/** The longest argument of a command. */
export const MAX_MCP_ARG_LENGTH = 512;

/** The most variables of a local server. */
const MAX_MCP_ENV_COUNT = 20;

/** The longest value of a variable. */
const MAX_MCP_ENV_VALUE_LENGTH = 4096;

/** The shortest token between Murphy and its runner (`MCP_RUNNER_TOKEN`). */
export const MCP_RUNNER_TOKEN_MIN_LENGTH = 32;

/** The commands a local server starts with. */
const COMMANDS = new Set(['npx', 'uvx']);

/** A name of a variable: upper case, digits and `_`, 64 characters at most. */
export const MCP_ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;

/**
 * The variables the runner sets itself, or that would change how `npx` and `uvx` run: their
 * shell, their cache, their configuration files, the libraries loaded first.
 */
const RESERVED_ENV = new Set([
  'PATH',
  'HOME',
  'TMPDIR',
  'NODE_OPTIONS',
  'NPM_CONFIG_CACHE',
  'NPM_CONFIG_CALL',
  'NPM_CONFIG_SHELL',
  'NPM_CONFIG_SCRIPT_SHELL',
  'NPM_CONFIG_NODE_OPTIONS',
  'NPM_CONFIG_USERCONFIG',
  'NPM_CONFIG_GLOBALCONFIG',
  'NPM_CONFIG_PREFIX',
  'NPM_CONFIG_UPDATE_NOTIFIER',
  'UV_CACHE_DIR',
  'UV_PYTHON_INSTALL_DIR',
]);

/**
 * The options of `npx` itself, before its package: only these. Any other (`-c`, `--call`,
 * `--shell`, `--registry`, `--prefix`…) is refused there. Past the package, or past `--`, the
 * options are the server's own: npx hands them on (`npx srv -c conf.json`).
 */
const NPX_FLAGS = new Set(['-y', '--yes', '-q', '--quiet', '--no']);

/** `-p <package>` and `--package <package>`: the package npx installs, its command after. */
const NPX_PACKAGE_OPTIONS = new Set(['-p', '--package']);

/** Whether the options of npx before its package are among those allowed, a package after them. */
function npxAllowed(rest: readonly string[]): boolean {
  /** The argument is the value of the option before it (`-p <package>`). */
  let value = false;
  for (const [index, arg] of rest.entries()) {
    if (value) {
      value = false;
      continue;
    }
    if (arg === '--') return index + 1 < rest.length;
    if (!arg.startsWith('-')) return true;
    if (NPX_FLAGS.has(arg) || /^--package=[^-]/.test(arg)) continue;
    const next = rest[index + 1];
    if (!NPX_PACKAGE_OPTIONS.has(arg) || next === undefined || next.startsWith('-')) return false;
    value = true;
  }
  return false;
}

/** `uvx --with-requirements <file>`: the packages of a file. */
const UVX_FILE_OPTION = /^--with-requirements(?:=|$)/;

/** A control character (a line break, a nul…). */
const CONTROL = /\p{Cc}/u;

/**
 * The command typed in one line, cut into arguments: spaces and tabs separate them, single and
 * double quotes hold spaces together and are taken out. Nothing is expanded: no variable, no `~`,
 * no pattern, no escape; `;`, `|` or `$(…)` are arguments like any other, and no shell ever reads
 * them. `null` for a quote left open.
 */
export function splitMcpCommand(line: string): string[] | null {
  const args: string[] = [];
  let current = '';
  /** An argument is open: `""` is one, empty. */
  let open = false;
  let quote: '"' | "'" | null = null;
  for (const char of line) {
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === ' ' || char === '\t') {
      if (open) args.push(current);
      current = '';
      open = false;
    } else {
      if (char === '"' || char === "'") quote = char;
      else current += char;
      open = true;
    }
  }
  if (quote !== null) return null;
  if (open) args.push(current);
  return args;
}

/**
 * The arguments written back in one line, as the owner would type them: `splitMcpCommand` gives
 * them back. An argument with a space or a quote goes between quotes; one with both kinds of
 * quotes, in pieces between double quotes, joined by `'"'`.
 */
export function formatMcpCommand(argv: readonly string[]): string {
  return argv
    .map((arg) => {
      if (/^[^\s'"]+$/.test(arg)) return arg;
      if (!arg.includes('"')) return `"${arg}"`;
      if (!arg.includes("'")) return `'${arg}'`;
      return arg
        .split('"')
        .map((part) => `"${part}"`)
        .join(`'"'`);
    })
    .join(' ');
}

/**
 * Whether the arguments may start a local server: `npx` or `uvx` first, a package after, 20
 * arguments at most of 1 to 512 characters, no control character. Before its package, npx takes
 * only `-y`, `-q`, `--no` and `-p`/`--package` (never `-c`, `--call`, `--shell`); uvx never reads
 * packages from a file (`--with-requirements`).
 */
export function isMcpArgvAllowed(argv: unknown): argv is string[] {
  if (!Array.isArray(argv) || argv.length < 2 || argv.length > MAX_MCP_ARGS) return false;
  const args: unknown[] = argv;
  if (
    !args.every(
      (arg): arg is string =>
        typeof arg === 'string' &&
        arg.length > 0 &&
        arg.length <= MAX_MCP_ARG_LENGTH &&
        !CONTROL.test(arg),
    )
  ) {
    return false;
  }
  const [command, ...rest] = args;
  if (command === undefined || !COMMANDS.has(command)) return false;
  if (command === 'npx') return npxAllowed(rest);
  return !rest.some((arg) => UVX_FILE_OPTION.test(arg));
}

/** Whether a name may be a variable of a local server: the pattern, and none the runner keeps. */
export function isMcpEnvNameAllowed(name: string): boolean {
  return MCP_ENV_NAME.test(name) && !RESERVED_ENV.has(name) && !name.startsWith('LD_');
}

/**
 * Whether the variables may go to a local server: 20 at most, each name allowed, each value of
 * 4 096 characters at most without a nul.
 */
export function isMcpEnvAllowed(env: unknown): env is Record<string, string> {
  if (typeof env !== 'object' || env === null || Array.isArray(env)) return false;
  const entries = Object.entries(env as Record<string, unknown>);
  if (entries.length > MAX_MCP_ENV_COUNT) return false;
  return entries.every(
    ([name, value]) =>
      isMcpEnvNameAllowed(name) &&
      typeof value === 'string' &&
      value.length <= MAX_MCP_ENV_VALUE_LENGTH &&
      !value.includes('\u0000'),
  );
}
