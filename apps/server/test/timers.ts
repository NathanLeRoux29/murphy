import { systemTimers, type Timers } from '../src/stream/reply.js';

interface ManualTimer {
  due: number;
  ms: number;
  callback: () => void;
  repeat: boolean;
}

/** Timers driven by hand: nothing fires until `advance` moves the clock. */
export interface ManualTimers extends Timers {
  /** Moves the clock forward, firing every timer that falls due on the way, in order. */
  advance(ms: number): void;
  /** How many timers are still pending: neither cleared nor, for a timeout, fired. */
  pending(): number;
}

export function manualTimers(): ManualTimers {
  const timers = new Map<number, ManualTimer>();
  let now = 0;
  let nextId = 1;
  const add = (callback: () => void, ms: number, repeat: boolean): number => {
    const id = nextId;
    nextId += 1;
    timers.set(id, { due: now + ms, ms, callback, repeat });
    return id;
  };
  const clear = (handle: unknown): void => {
    timers.delete(handle as number);
  };
  return {
    setTimeout: (callback, ms) => add(callback, ms, false),
    setInterval: (callback, ms) => add(callback, ms, true),
    clearTimeout: clear,
    clearInterval: clear,
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next: [number, ManualTimer] | undefined;
        for (const entry of timers) {
          if (entry[1].due <= target && (next === undefined || entry[1].due < next[1].due)) {
            next = entry;
          }
        }
        if (next === undefined) break;
        const [id, timer] = next;
        now = timer.due;
        if (timer.repeat) timer.due += timer.ms;
        else timers.delete(id);
        timer.callback();
      }
      now = target;
    },
    pending: () => timers.size,
  };
}

/** The real timers, remembering every handle created and not cleared yet. */
export interface RecordingTimers extends Timers {
  /** How many timers were created, timeouts and intervals together. */
  created(): number;
  /** How many of them were never cleared (a timeout that fired still counts until cleared). */
  uncleared(): number;
}

export function recordingTimers(): RecordingTimers {
  const live = new Set<unknown>();
  let created = 0;
  const track = <T>(handle: T): T => {
    created += 1;
    live.add(handle);
    return handle;
  };
  return {
    setTimeout: (callback, ms) => track(systemTimers.setTimeout(callback, ms)),
    setInterval: (callback, ms) => track(systemTimers.setInterval(callback, ms)),
    clearTimeout(handle) {
      live.delete(handle);
      systemTimers.clearTimeout(handle);
    },
    clearInterval(handle) {
      live.delete(handle);
      systemTimers.clearInterval(handle);
    },
    created: () => created,
    uncleared: () => live.size,
  };
}
