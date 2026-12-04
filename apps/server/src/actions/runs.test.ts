import { describe, expect, it } from 'vitest';
import { ActionRuns } from './runs.js';

describe('ActionRuns', () => {
  it('runs the work with a signal of its own, and gives its result', async () => {
    const runs = new ActionRuns();
    let given: AbortSignal | undefined;
    const result = await runs.run((signal) => {
      given = signal;
      return Promise.resolve('fait');
    });
    expect(result).toBe('fait');
    expect(given?.aborted).toBe(false);
  });

  it('lets every run end on its own on close, and starts none afterwards', async () => {
    const runs = new ActionRuns();
    let finish: (value: string) => void = () => undefined;
    let given: AbortSignal | undefined;
    const running = runs.run(
      (signal) =>
        new Promise<string>((resolve) => {
          given = signal;
          finish = resolve;
        }),
    );
    const order: string[] = [];
    const closing = runs.close().then(() => {
      order.push('closed');
    });
    expect(runs.closed).toBe(true);
    expect(runs.run(() => Promise.resolve('trop tard'))).toBeUndefined();
    await Promise.resolve();
    order.push('run ended');
    finish('faite');
    await closing;
    expect(await running).toBe('faite');
    expect(order).toEqual(['run ended', 'closed']);
    expect(given?.aborted).toBe(false);
  });

  it('aborts every run on shutdown, waits for them, and starts none afterwards', async () => {
    const runs = new ActionRuns();
    const order: string[] = [];
    const running = runs.run(
      (signal) =>
        new Promise<string>((resolve) => {
          signal.addEventListener('abort', () => {
            setTimeout(() => {
              order.push('run ended');
              resolve('interrompue');
            }, 5);
          });
        }),
    );
    await runs.abortAll();
    order.push('shutdown done');
    expect(await running).toBe('interrompue');
    expect(order).toEqual(['run ended', 'shutdown done']);
    expect(runs.closed).toBe(true);
    expect(runs.run(() => Promise.resolve('trop tard'))).toBeUndefined();
  });

  it('waits on shutdown for a run that fails, without failing itself', async () => {
    const runs = new ActionRuns();
    const failing = runs.run(() => Promise.reject(new Error('panne')));
    await expect(runs.abortAll()).resolves.toBeUndefined();
    await expect(failing).rejects.toThrow('panne');
  });
});
