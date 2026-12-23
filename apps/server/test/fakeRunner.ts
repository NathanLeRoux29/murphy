import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Launcher, startRunner } from '@murphy/mcp-runner';

/** The token between Murphy and the fake runner: 32 characters at least, as the real one. */
export const FAKE_RUNNER_TOKEN = 'jeton-du-faux-runner-0123456789abcdef';

/** The binary stdio of « Notes de test ». */
const NOTES_CLI = fileURLToPath(
  new URL('../../../packages/mcp-test-server/src/cli.ts', import.meta.url),
);

/** What npm says of a package it cannot find, then stops. */
const UNKNOWN_PACKAGE = `process.stderr.write('npm error 404 Not Found\\n'); process.exit(1);`;

export interface FakeRunner {
  /** `http://127.0.0.1:<port>`: `MCP_RUNNER_URL`. */
  url: string;
  token: string;
  /** Each process started: its arguments and its environment. */
  started: { argv: readonly string[]; env: Readonly<Record<string, string>> }[];
  close(): Promise<void>;
}

/**
 * The runner of the local MCP servers, the real one (`@murphy/mcp-runner`), but without any
 * isolation: no user of their own, no limit, a temporary folder per slot. `npx murphy-mcp-test …`
 * (options before the package skipped, a version after `@` too) starts « Notes de test » on its
 * standard streams; any other package stops at once, as npm does for one it cannot find. For the
 * tests of the server and the end-to-end server: never in production.
 */
export async function startFakeRunner(options: { stopGraceMs?: number } = {}): Promise<FakeRunner> {
  const root = mkdtempSync(join(tmpdir(), 'murphy-fake-runner-'));
  const started: FakeRunner['started'] = [];
  const launcher: Launcher = {
    home: (slot) => join(root, String(slot)),
    prepare: () => Promise.resolve(),
    clear: () => Promise.resolve(),
    spawn(_slot, argv, env) {
      started.push({ argv, env });
      const rest = argv.slice(1);
      const at = rest.findIndex((arg) => !arg.startsWith('-'));
      const name = (rest[at] ?? '').replace(/(?<=.)@.*$/, '');
      const args =
        name === 'murphy-mcp-test' ? [NOTES_CLI, ...rest.slice(at + 1)] : ['-e', UNKNOWN_PACKAGE];
      return spawn(process.execPath, args, { cwd: root, env, detached: true, stdio: 'pipe' });
    },
  };
  const runner = await startRunner({
    token: FAKE_RUNNER_TOKEN,
    host: '127.0.0.1',
    port: 0,
    launcher,
    log: { info: () => undefined, warn: () => undefined },
    ...options,
  });
  return {
    url: runner.url,
    token: FAKE_RUNNER_TOKEN,
    started,
    async close() {
      await runner.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
