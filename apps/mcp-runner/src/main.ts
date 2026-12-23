// Point d'entrée de l'image murphy-mcp-runner : lit l'environnement, lance le runner, et arrête
// tous les serveurs locaux sur SIGTERM (docker stop).
import { loadRunnerConfig } from './config.js';
import { createIsolatedLauncher, makeSlotFolders } from './isolation.js';
import { startRunner } from './runner.js';
import type { RunnerLog } from './servers.js';

/** One JSON line per event on the output: identifiers, numbers and fixed reasons only. */
function line(level: string) {
  return (fields: Record<string, unknown>, message: string): void => {
    process.stdout.write(
      `${JSON.stringify({ time: Date.now(), level, msg: message, ...fields })}\n`,
    );
  };
}

const log: RunnerLog = { info: line('info'), warn: line('warn') };

let config;
try {
  config = loadRunnerConfig(process.env);
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
}

// The folder of each slot, made by its user before any server runs; the runner stops without them.
try {
  await makeSlotFolders();
} catch {
  log.warn({}, 'mcp runner slots not ready');
  process.exit(1);
}

const runner = await startRunner({ ...config, launcher: createIsolatedLauncher(), log });
log.info({ port: config.port }, 'mcp runner listening');

let stopping = false;
const stop = (): void => {
  if (stopping) return;
  stopping = true;
  void runner.close().finally(() => {
    process.exit(0);
  });
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
