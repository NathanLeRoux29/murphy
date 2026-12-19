import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { runSandboxed, SANDBOX_MEMORY_CHECK_MS, sandboxExecArgv } from './sandbox.js';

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
