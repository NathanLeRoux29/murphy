function ignore(): void {
  // Only the settling matters: the run's own caller handles its result and its failure.
}

/**
 * The actions being carried out, each with its abort signal. A shutdown first lets them end on
 * their own for a while (`close`), for a tool may be writing outside, then aborts the others
 * (`abortAll`); either way it waits for each run, outcome saved included, so that no run writes
 * to a closed database.
 */
export class ActionRuns {
  readonly #controllers = new Set<AbortController>();
  /** Settle with the runs, never reject: what a shutdown waits for. */
  readonly #running = new Set<Promise<void>>();
  #closed = false;

  /** Whether the server is shutting down: `run` then starts nothing. */
  get closed(): boolean {
    return this.#closed;
  }

  /** Runs `work` with a signal of its own; `undefined`, without calling it, once shut down. */
  run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> | undefined {
    if (this.#closed) return undefined;
    const controller = new AbortController();
    this.#controllers.add(controller);
    const result = (async () => {
      try {
        return await work(controller.signal);
      } finally {
        this.#controllers.delete(controller);
      }
    })();
    const settled: Promise<void> = result.then(ignore, ignore).then(() => {
      this.#running.delete(settled);
    });
    this.#running.add(settled);
    return result;
  }

  /** The server is shutting down: no run starts any more; settles once every run has ended. */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all(this.#running);
  }

  /** The server is shutting down: no run starts any more, every run is aborted and waited for. */
  async abortAll(): Promise<void> {
    this.#closed = true;
    for (const controller of this.#controllers) controller.abort();
    await Promise.all(this.#running);
  }
}
