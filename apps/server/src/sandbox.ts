import { type ChildProcess, fork, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';

/**
 * The processes that go through what came from outside (a web page, a document), so that one
 * built to be slow or huge never blocks, nor crashes, the server. Not worker threads: V8
 * sometimes aborts the whole process when a worker reaches its heap limit, and the server would
 * then end.
 */

/** Where a process that failed is reported: the server's log (pino). */
export interface SandboxLog {
  warn(details: object, message: string): void;
}

/**
 * Node's permission model: the process may read its own file, a bundle with its packages, and
 * nothing else (not the server's `.env` nor its database, even through the links pnpm makes); it
 * may not write, nor start a process or a worker, nor load a native addon. Its heap (old
 * generation) is bounded; the rest of its memory (Buffers, zlib) is not: see `maxRssMb`.
 *
 * Node 24 has no `--allow-net`: the permission model does not cover the network, and the process
 * keeps its access to it. What it runs never opens a connection of its own accord (no fetch of
 * a font, a picture or a file named in what it reads).
 */
export function sandboxExecArgv(file: string, memoryMb: number): string[] {
  return [`--max-old-space-size=${String(memoryMb)}`, '--permission', `--allow-fs-read=${file}`];
}

/** How often the resident memory of a process is read, when it is bounded (`maxRssMb`). */
export const SANDBOX_MEMORY_CHECK_MS = 100;

/** The resident memory of a process (`VmRSS`, Linux), in MiB; `undefined` where it cannot be read. */
async function residentMb(pid: number): Promise<number | undefined> {
  try {
    const status = await readFile(`/proc/${String(pid)}/status`, 'utf8');
    const kb = /^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1];
    return kb === undefined ? undefined : Number(kb) / 1024;
  } catch {
    return undefined;
  }
}

/**
 * Reads the resident memory of the process every SANDBOX_MEMORY_CHECK_MS, and calls `past` with
 * it once it goes over `maxRssMb`; nothing where the system does not tell it. Stopped by
 * `clearInterval`.
 */
function watchMemory(
  pid: number | undefined,
  maxRssMb: number | undefined,
  past: (rssMb: number) => void,
): NodeJS.Timeout | undefined {
  if (pid === undefined || maxRssMb === undefined) return undefined;
  const watch = setInterval(() => {
    void residentMb(pid).then((rssMb) => {
      if (rssMb !== undefined && rssMb > maxRssMb) past(Math.round(rssMb));
    });
  }, SANDBOX_MEMORY_CHECK_MS);
  watch.unref();
  return watch;
}

/** The processes running, killed with the server. */
const live = new Set<ChildProcess>();

/** Kills every sandboxed process still running: the server exits, they would outlive it. */
export function killLiveSandboxes(): void {
  for (const child of live) child.kill('SIGKILL');
}

process.on('exit', killLiveSandboxes);

/** Every turn taken, and as many callers waiting as allowed: the caller is told at once. */
export class TurnsFullError extends Error {
  constructor() {
    super('Too many callers wait their turn.');
    this.name = 'TurnsFullError';
  }
}

/**
 * Turns shared by the callers of one kind of work: at most `max` at once, at most `maxWaiting`
 * others waiting (the next ones rejected with TurnsFullError). The function given waits for a
 * turn, and rejects with the signal's reason if it aborts first (or had already), the turn then
 * going to the next; it resolves with the function that frees the turn.
 */
export function createTurns(
  max: number,
  maxWaiting = Infinity,
): (signal: AbortSignal) => Promise<() => void> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return (signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason as Error);
        return;
      }
      const start = (): void => {
        running += 1;
        let freed = false;
        resolve(() => {
          if (freed) return;
          freed = true;
          running -= 1;
          waiting.shift()?.();
        });
      };
      if (running < max) {
        start();
        return;
      }
      if (waiting.length >= maxWaiting) {
        reject(new TurnsFullError());
        return;
      }
      const onAbort = (): void => {
        waiting.splice(waiting.indexOf(turn), 1);
        reject(signal.reason as Error);
      };
      const turn = (): void => {
        signal.removeEventListener('abort', onAbort);
        start();
      };
      waiting.push(turn);
      signal.addEventListener('abort', onAbort, { once: true });
    });
}

export interface SandboxRun {
  /** The bundle the process runs, the one file it may read. */
  file: string;
  execArgv: string[];
  /** What the process is sent, its only message. */
  job: unknown;
  /** Kills the process when it aborts: the promise then rejects with its reason. */
  signal: AbortSignal;
  log: SandboxLog;
  /** What the log says of a process that ended without an answer. */
  failureMessage: string;
  /** `advanced` sends bytes as they are (structured clone), rather than through JSON. */
  serialization?: 'json' | 'advanced';
  /**
   * The resident memory (heap, Buffers, zlib: all of it) past which the process is killed, read
   * every SANDBOX_MEMORY_CHECK_MS: it then fails. Unbounded when not given, or where the system
   * does not tell it (`/proc`, Linux only).
   */
  maxRssMb?: number;
}

/**
 * Runs the job in a process of its own, with an empty environment (no secret of the server):
 * resolves with its first answer, or with `undefined` when it fails (could not start, crashed,
 * out of memory, past `maxRssMb`...), the log then saying how it ended, never what it read. The
 * process is killed once it answered, failed, or the signal aborted.
 */
export function runSandboxed(run: SandboxRun): Promise<unknown> {
  const { file, execArgv, job, signal, log, failureMessage } = run;
  return new Promise((resolve, reject) => {
    // Aborted already (its time spent waiting a turn, say): nothing is started.
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    let child: ChildProcess | undefined;
    let watch: NodeJS.Timeout | undefined = undefined;
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      signal.removeEventListener('abort', onAbort);
      if (child !== undefined) {
        live.delete(child);
        child.kill('SIGKILL');
      }
      finish();
    };
    const onAbort = (): void => {
      settle(() => {
        reject(signal.reason as Error);
      });
    };
    const fail = (details: object): void => {
      settle(() => {
        log.warn(details, failureMessage);
        resolve(undefined);
      });
    };
    const failWith = (error: unknown): void => {
      fail({ code: (error as NodeJS.ErrnoException | null)?.code });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      child = fork(file, [], {
        env: {},
        execArgv,
        // Its output, a crash report included, never reaches the server's log.
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        serialization: run.serialization ?? 'json',
      });
    } catch (error) {
      failWith(error);
      return;
    }
    live.add(child);
    const { maxRssMb } = run;
    watch = watchMemory(child.pid, maxRssMb, (rssMb) => {
      fail({ rssMb, maxRssMb });
    });
    // Could not start (EAGAIN, ENOMEM…), or could not be sent the job: without a listener,
    // Node would throw, and the server end.
    child.on('error', failWith);
    child.once('message', (reply: unknown) => {
      settle(() => {
        resolve(reply);
      });
    });
    // `close` rather than `exit`: an answer may still be on its way when the process exits.
    child.once('close', (code: number | null, signalCode: NodeJS.Signals | null) => {
      fail({ code, signal: signalCode });
    });
    try {
      child.send(job as object, (error) => {
        if (error !== null) failWith(error);
      });
    } catch (error) {
      // No channel to send it on, or the channel already closed.
      failWith(error);
    }
  });
}

export interface SandboxCommand {
  /** The program, by its absolute path: the process has no `PATH` to look it up. */
  command: string;
  args: readonly string[];
  /** What the program reads on stdin. */
  input: Uint8Array;
  /** Kills the program when it aborts: the promise then rejects with its reason. */
  signal: AbortSignal;
  log: SandboxLog;
  /** What the log says of a program that failed. */
  failureMessage: string;
  /** The resident memory past which the program is killed (see `SandboxRun.maxRssMb`). */
  maxRssMb: number;
  /** The most bytes it may write on stdout: past this, it is killed. */
  maxOutputBytes: number;
}

/** How a program ended by itself: its exit code, and what it wrote on stdout. */
export interface CommandResult {
  code: number;
  output: Buffer;
}

/**
 * Runs a native program (one Node's permission model cannot hold) on what came from outside:
 * without any environment (no secret of the server, no `PATH`, no `HOME`), from the root folder,
 * its input on stdin and its output read from stdout, its errors thrown away. Resolves with its
 * exit code and output; with `undefined` when it fails (could not start, killed by a signal, past
 * `maxRssMb` or `maxOutputBytes`), the log saying how, never what it read. The program is
 * killed once it failed or the signal aborted; it may still read any file the server may, and
 * reach the network: only a program that does neither of its own accord is to be run here.
 */
export function runSandboxedCommand(run: SandboxCommand): Promise<CommandResult | undefined> {
  const { command, args, input, signal, log, failureMessage, maxRssMb, maxOutputBytes } = run;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    let child: ChildProcess | undefined;
    let watch: NodeJS.Timeout | undefined = undefined;
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      signal.removeEventListener('abort', onAbort);
      if (child !== undefined) {
        live.delete(child);
        child.kill('SIGKILL');
      }
      finish();
    };
    const onAbort = (): void => {
      settle(() => {
        reject(signal.reason as Error);
      });
    };
    const fail = (details: object): void => {
      settle(() => {
        log.warn(details, failureMessage);
        resolve(undefined);
      });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      child = spawn(command, args, { env: {}, cwd: '/', stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (error) {
      fail({ code: (error as NodeJS.ErrnoException | null)?.code });
      return;
    }
    live.add(child);
    watch = watchMemory(child.pid, maxRssMb, (rssMb) => {
      fail({ rssMb, maxRssMb });
    });
    // Could not start (ENOENT, EAGAIN…): without a listener, Node would throw.
    child.on('error', (error: NodeJS.ErrnoException) => {
      fail({ code: error.code });
    });
    const chunks: Buffer[] = [];
    let outputBytes = 0;
    child.stdout?.on('data', (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        fail({ maxOutputBytes });
        return;
      }
      chunks.push(chunk);
    });
    child.once('close', (code: number | null, signalCode: NodeJS.Signals | null) => {
      if (code === null) {
        fail({ code, signal: signalCode });
        return;
      }
      settle(() => {
        resolve({ code, output: Buffer.concat(chunks) });
      });
    });
    // A program that exits before reading all its input breaks the pipe (EPIPE): that is no
    // failure of its own, its exit code says how it ended.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}
