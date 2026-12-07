import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { browserCommand, terminalIo, type Spawn } from './terminal.js';

/** A child process that does nothing, as `spawn` gives it. */
class FakeChild extends EventEmitter {
  unrefs = 0;
  unref() {
    this.unrefs += 1;
  }
}

function setUp(spawn?: Spawn) {
  const input = new PassThrough();
  const output = new PassThrough();
  let written = '';
  output.on('data', (chunk: Buffer) => (written += chunk.toString('utf8')));
  const calls: { command: string; args: readonly string[]; options: object }[] = [];
  const child = new FakeChild();
  const io = terminalIo({
    input,
    output,
    platform: 'linux',
    spawn:
      spawn ??
      ((command, args, options) => {
        calls.push({ command, args, options });
        return child;
      }),
  });
  return { io, input, written: () => written, calls, child };
}

describe('browserCommand', () => {
  it.each([
    ['linux', 'xdg-open'],
    ['darwin', 'open'],
    ['win32', 'explorer.exe'],
    ['freebsd', 'xdg-open'],
  ] as const)('opens the browser on %s with %s', (platform, command) => {
    expect(browserCommand(platform)).toBe(command);
  });
});

describe('the terminal of the Google commands', () => {
  it('prints one line at a time', () => {
    const { io, written } = setUp();
    io.print('Agenda Google connecté.');
    expect(written()).toBe('Agenda Google connecté.\n');
  });

  it('reads the lines typed, until told to stop', async () => {
    const { io, input } = setUp();
    const lines: string[] = [];
    const stop = io.onLine((line) => lines.push(line));
    input.write('http://127.0.0.1:1/?code=a&state=b\n');
    await expect.poll(() => lines).toEqual(['http://127.0.0.1:1/?code=a&state=b']);
    stop();
    input.write('ignoré\n');
    await new Promise((resolve) => setImmediate(resolve));
    expect(lines).toHaveLength(1);
  });

  it('opens the browser without a shell, detached, and does not wait for it', () => {
    const { io, calls, child } = setUp();
    io.openBrowser('https://exemple.test/?a=1&b=2');
    expect(calls).toEqual([
      {
        command: 'xdg-open',
        args: ['https://exemple.test/?a=1&b=2'],
        options: { stdio: 'ignore', detached: true, shell: false },
      },
    ]);
    expect(child.unrefs).toBe(1);
    // No browser (a container): the failure goes unnoticed.
    expect(() => child.emit('error', new Error('spawn xdg-open ENOENT'))).not.toThrow();
  });

  it('stays silent when the browser cannot even be launched', () => {
    const { io } = setUp(() => {
      throw new Error('EACCES');
    });
    expect(() => {
      io.openBrowser('https://exemple.test/');
    }).not.toThrow();
  });
});
