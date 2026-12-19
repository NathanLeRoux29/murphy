import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  runSandboxed,
  runSandboxedCommand,
  SANDBOX_MEMORY_CHECK_MS,
  sandboxExecArgv,
} from './sandbox.js';

const dir = mkdtempSync(join(tmpdir(), 'murphy-sandbox-'));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A script for the sandbox, written to a file of its own: the one file it may read. */
function script(name: string, code: string): string {
  const file = join(dir, name);
  writeFileSync(file, code);
  return file;
}

function silentLog() {
  return { warn: vi.fn<(details: object, message: string) => void>() };
}

describe('runSandboxed', () => {
  it('gives the first answer of the process', async () => {
    const file = script('echo.mjs', "process.once('message', (job) => process.send({ job }));");
    const reply = await runSandboxed({
      file,
      execArgv: sandboxExecArgv(file, 64),
      job: 'bonjour',
      signal: AbortSignal.timeout(10_000),
      log: silentLog(),
      failureMessage: 'failed',
      maxRssMb: 256,
    });
    expect(reply).toEqual({ job: 'bonjour' });
  });

  it(`kills a process whose resident memory passes its bound, Buffers counted, within about ${String(SANDBOX_MEMORY_CHECK_MS)} ms`, async () => {
    expect(SANDBOX_MEMORY_CHECK_MS).toBe(100);
    // Buffers live outside the heap: `--max-old-space-size` never sees them.
    const file = script(
      'hog.mjs',
      `const kept = [];
       process.once('message', () => {
         const grow = () => { kept.push(Buffer.alloc(16 * 1024 * 1024, 1)); setTimeout(grow, 5); };
         grow();
       });`,
    );
    const log = silentLog();
    const started = Date.now();
    const reply = await runSandboxed({
      file,
      execArgv: sandboxExecArgv(file, 64),
      job: 'go',
      signal: AbortSignal.timeout(30_000),
      log,
      failureMessage: 'failed',
      maxRssMb: 200,
    });
    expect(reply).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(log.warn).toHaveBeenCalledWith(
      { rssMb: expect.any(Number) as number, maxRssMb: 200 },
      'failed',
    );
    const [details] = log.warn.mock.calls[0] ?? [];
    expect((details as { rssMb: number }).rssMb).toBeGreaterThan(200);
  });
});

describe('runSandboxedCommand', () => {
  const base = {
    signal: new AbortController().signal,
    failureMessage: 'failed',
    maxRssMb: 256,
    maxOutputBytes: 1024 * 1024,
  };

  it('gives the program its input on stdin, and gives back its code and output', async () => {
    const input = Buffer.from('bonjour\n'.repeat(10_000));
    expect(
      await runSandboxedCommand({
        ...base,
        command: '/bin/cat',
        args: [],
        input,
        log: silentLog(),
      }),
    ).toEqual({ code: 0, output: input });
    expect(
      await runSandboxedCommand({
        ...base,
        command: '/bin/sh',
        args: ['-c', 'exit 3'],
        input: Buffer.alloc(0),
        log: silentLog(),
      }),
    ).toEqual({ code: 3, output: Buffer.alloc(0) });
  });

  it('runs the program without any environment, in the root folder', async () => {
    const result = await runSandboxedCommand({
      ...base,
      command: '/bin/sh',
      args: ['-c', '/usr/bin/env; pwd'],
      input: Buffer.alloc(0),
      log: silentLog(),
    });
    // `sh` sets PWD (and a few) itself: nothing of the server's environment comes through.
    const lines = result?.output.toString().trim().split('\n') ?? [];
    expect(lines.at(-1)).toBe('/');
    expect(lines.filter((line) => /^(PATH|HOME|ACCESS_TOKEN|LLM_)/u.test(line))).toEqual([]);
  });

  it('kills a program whose output goes past its bound', async () => {
    const log = silentLog();
    const result = await runSandboxedCommand({
      ...base,
      command: '/bin/cat',
      args: [],
      input: Buffer.alloc(2 * 1024 * 1024),
      maxOutputBytes: 1024 * 1024,
      log,
    });
    expect(result).toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith({ maxOutputBytes: 1024 * 1024 }, 'failed');
  });

  it('kills a program whose resident memory passes its bound', async () => {
    const log = silentLog();
    const hog =
      'const kept = []; const grow = () => { kept.push(Buffer.alloc(16 * 1024 * 1024, 1)); setTimeout(grow, 5); }; grow();';
    const result = await runSandboxedCommand({
      ...base,
      command: process.execPath,
      args: ['-e', hog],
      input: Buffer.alloc(0),
      signal: AbortSignal.timeout(30_000),
      maxRssMb: 200,
      log,
    });
    expect(result).toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(
      { rssMb: expect.any(Number) as number, maxRssMb: 200 },
      'failed',
    );
  });

  it('kills the program as soon as the signal aborts, and rejects with its reason', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = runSandboxedCommand({
      ...base,
      command: '/bin/sleep',
      args: ['10'],
      input: Buffer.alloc(0),
      signal: controller.signal,
      log: silentLog(),
    });
    setTimeout(() => {
      controller.abort(new Error('time is up'));
    }, 50);
    await expect(pending).rejects.toThrow('time is up');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('fails, logged by its code, when the program cannot start', async () => {
    const log = silentLog();
    expect(
      await runSandboxedCommand({
        ...base,
        command: '/nonexistent/program',
        args: [],
        input: Buffer.from('x'),
        log,
      }),
    ).toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith({ code: 'ENOENT' }, 'failed');
  });

  it('takes a program that exits without reading its input', async () => {
    expect(
      await runSandboxedCommand({
        ...base,
        command: '/bin/true',
        args: [],
        input: Buffer.alloc(4 * 1024 * 1024),
        log: silentLog(),
      }),
    ).toEqual({ code: 0, output: Buffer.alloc(0) });
  });
});
