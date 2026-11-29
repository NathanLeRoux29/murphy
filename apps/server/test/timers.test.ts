import { describe, expect, it, vi } from 'vitest';
import { manualTimers, recordingTimers } from './timers.js';

describe('manualTimers', () => {
  it('fires timeouts once and intervals repeatedly, in order, only when the clock moves', () => {
    const timers = manualTimers();
    const fired: string[] = [];
    timers.setInterval(() => fired.push('interval'), 20);
    timers.setTimeout(() => fired.push('timeout'), 30);
    expect(fired).toEqual([]);

    timers.advance(50);
    expect(fired).toEqual(['interval', 'timeout', 'interval']);
    expect(timers.pending()).toBe(1);
    timers.advance(10);
    expect(fired).toHaveLength(4);
  });

  it('never fires a cleared timer', () => {
    const timers = manualTimers();
    const callback = vi.fn();
    const timeout = timers.setTimeout(callback, 10);
    const interval = timers.setInterval(callback, 10);
    timers.clearTimeout(timeout);
    timers.clearInterval(interval);
    timers.advance(100);
    expect(callback).not.toHaveBeenCalled();
    expect(timers.pending()).toBe(0);
  });

  it('fires a timer created by a callback when it falls due within the same advance', () => {
    const timers = manualTimers();
    const fired: number[] = [];
    timers.setTimeout(() => {
      fired.push(1);
      timers.setTimeout(() => fired.push(2), 10);
    }, 10);
    timers.advance(20);
    expect(fired).toEqual([1, 2]);
  });
});

describe('recordingTimers', () => {
  it('counts the real timers created and those not cleared yet', async () => {
    const timers = recordingTimers();
    const interval = timers.setInterval(() => undefined, 1_000);
    let fired = false;
    const timeout = timers.setTimeout(() => {
      fired = true;
    }, 1);
    expect(timers.created()).toBe(2);
    expect(timers.uncleared()).toBe(2);

    await vi.waitFor(() => {
      expect(fired).toBe(true);
    });
    // A timeout that fired is still counted until it is cleared.
    expect(timers.uncleared()).toBe(2);
    timers.clearTimeout(timeout);
    timers.clearInterval(interval);
    expect(timers.uncleared()).toBe(0);
    expect(timers.created()).toBe(2);
  });
});
