import type { Timers } from '../src/api/client';

/** Timers driven by hand: nothing fires until `advance` moves the clock. */
export interface ManualTimers extends Timers {
  /** Moves the clock forward, firing every timer that falls due on the way, in order. */
  advance(ms: number): void;
  /** How many timers are still pending: neither cleared nor fired. */
  pending(): number;
}

export function manualTimers(): ManualTimers {
  const timers = new Map<number, { due: number; callback: () => void }>();
  let now = 0;
  let nextId = 1;
  return {
    setTimeout(callback, ms) {
      const id = nextId;
      nextId += 1;
      timers.set(id, { due: now + ms, callback });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next: [number, { due: number; callback: () => void }] | undefined;
        for (const entry of timers) {
          if (entry[1].due <= target && (next === undefined || entry[1].due < next[1].due)) {
            next = entry;
          }
        }
        if (next === undefined) break;
        const [id, timer] = next;
        now = timer.due;
        timers.delete(id);
        timer.callback();
      }
      now = target;
    },
    pending: () => timers.size,
  };
}
