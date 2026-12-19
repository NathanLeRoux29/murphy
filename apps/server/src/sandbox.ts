import { type ChildProcess, fork } from 'node:child_process';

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
 * generation) is bounded.
 */
export function sandboxExecArgv(file: string, memoryMb: number): string[] {
  return [`--max-old-space-size=${String(memoryMb)}`, '--permission', `--allow-fs-read=${file}`];
}

/** The processes running, killed with the server. */
const live = new Set<ChildProcess>();

/** Kills every sandboxed process still running: the server exits, they would outlive it. */
export function killLiveSandboxes(): void {
  for (const child of live) child.kill('SIGKILL');
}

process.on('exit', killLiveSandboxes);

/**
 * Turns shared by the callers of one kind of work: at most `max` at once, the others waiting.
 * The function given waits for a turn, and rejects with the signal's reason if it aborts first,
 * the turn then going to the next; it resolves with the function that frees the turn.
 */
export function createTurns(max: number): (signal: AbortSignal) => Promise<() => void> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return (signal) =>
    new Promise((resolve, reject) => {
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
}

/**
 * Runs the job in a process of its own, with an empty environment (no secret of the server):
 * resolves with its first answer, or with `undefined` when it fails (could not start, crashed,
 * out of memory...), the log then saying how it ended, never what it read. The process is killed
 * once it answered, failed, or the signal aborted.
 */
export function runSandboxed(run: SandboxRun): Promise<unknown> {
  const { file, execArgv, job, signal, log, failureMessage } = run;
  return new Promise((resolve, reject) => {
    let child: ChildProcess | undefined;
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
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
