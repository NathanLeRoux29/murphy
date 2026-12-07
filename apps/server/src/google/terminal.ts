import { spawn as spawnProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { CommandIo } from './connect.js';

/** What `openBrowser` needs of `child_process.spawn`. */
export type Spawn = (
  command: string,
  args: readonly string[],
  options: { stdio: 'ignore'; detached: true; shell: false },
) => { on(event: 'error', listener: () => void): unknown; unref(): void };

/**
 * The program that opens an address in the browser of the system, launched without a shell (the
 * address is one argument, never read by a shell): `start` is a shell command, `explorer.exe` the
 * same without a shell.
 */
export function browserCommand(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return 'open';
  if (platform === 'win32') return 'explorer.exe';
  return 'xdg-open';
}

/** The terminal of the Google commands: lines printed on `output`, read from `input`. */
export function terminalIo({
  input = process.stdin,
  output = process.stdout,
  platform = process.platform,
  spawn = spawnProcess,
}: {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  platform?: NodeJS.Platform;
  spawn?: Spawn;
} = {}): CommandIo {
  return {
    print(line) {
      output.write(`${line}\n`);
    },
    onLine(listener) {
      const lines = createInterface({ input, terminal: false });
      lines.on('line', listener);
      return () => {
        lines.close();
      };
    },
    openBrowser(address) {
      try {
        const child = spawn(browserCommand(platform), [address], {
          stdio: 'ignore',
          detached: true,
          shell: false,
        });
        // No browser (a container, a server without a screen): the address is printed anyway.
        child.on('error', () => undefined);
        child.unref();
      } catch {
        // Same: the owner opens the address printed.
      }
    },
  };
}
