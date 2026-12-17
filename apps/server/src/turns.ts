/**
 * Works run one after the other by key: a work starts once the ones started before it under the
 * same key are over, whatever they ended in; at once when none is. A key is forgotten once its
 * last work ends. In this process alone: the server runs as one.
 */
export function oneAfterAnother(): <T>(key: string, work: () => Promise<T>) => Promise<T> {
  const queued = new Map<string, Promise<unknown>>();
  return <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const before = queued.get(key);
    const run = before === undefined ? work() : before.then(work, work);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    queued.set(key, settled);
    void settled.then(() => {
      if (queued.get(key) === settled) queued.delete(key);
    });
    return run;
  };
}
