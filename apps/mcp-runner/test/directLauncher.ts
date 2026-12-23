import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Launcher } from '../src/isolation.js';

/** The binary stdio of « Notes de test ». */
const NOTES_CLI = fileURLToPath(
  new URL('../../../packages/mcp-test-server/src/cli.ts', import.meta.url),
);

/**
 * The packages the tests run in place of a real one:
 * - `murphy-mcp-test`: « Notes de test » on its standard streams, its options after it;
 * - `murphy-sourd`: deaf to `SIGTERM`, a child of its own deaf too, whose pid it writes on its
 *   error output (« enfant <pid> »);
 * - `murphy-bavard`: writes 5 MB on its output without a line break;
 * - `murphy-fuite`: writes its variable `DICO_CLE` on its error output, then stops.
 */
const SCRIPTS: Record<string, string> = {
  'murphy-sourd': `
    process.on('SIGTERM', () => {});
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' });
    process.stderr.write('enfant ' + child.pid + '\\n');
    setInterval(() => {}, 1000);
  `,
  'murphy-bavard': `
    process.stdout.write('x'.repeat(5 * 1024 * 1024));
    setInterval(() => {}, 1000);
  `,
  'murphy-fuite': `
    process.stderr.write('Clé refusée : ' + process.env.DICO_CLE + '\\n');
    process.exit(3);
  `,
};

export interface DirectLauncher extends Launcher {
  /** Each start: its slot, its arguments, its environment. */
  started: { slot: number; argv: readonly string[]; env: Readonly<Record<string, string>> }[];
  /** The slots emptied after a stop. */
  cleared: number[];
  /** Removes the folders of the slots. */
  dispose: () => void;
}

/**
 * Starts the test packages without any isolation: no user of their own, no limit, a temporary
 * folder for each slot. The command's options before the package (`-y`) are skipped.
 */
export function directLauncher(): DirectLauncher {
  const root = mkdtempSync(join(tmpdir(), 'runner-direct-'));
  const started: DirectLauncher['started'] = [];
  const cleared: number[] = [];
  const home = (slot: number) => join(root, String(slot));
  return {
    started,
    cleared,
    home,
    prepare: () => Promise.resolve(),
    clear: (slot) => {
      cleared.push(slot);
      return Promise.resolve();
    },
    spawn(slot, argv, env) {
      started.push({ slot, argv, env });
      const [, ...rest] = argv;
      const at = rest.findIndex((arg) => !arg.startsWith('-'));
      const name = rest[at] ?? '';
      const options = rest.slice(at + 1);
      const script = SCRIPTS[name];
      const args = script === undefined ? [NOTES_CLI, ...options] : ['-e', script];
      return spawn(process.execPath, args, { cwd: root, env, detached: true, stdio: 'pipe' });
    },
    dispose() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
