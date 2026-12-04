import type { Action } from '@murphy/shared';
import { describe, expect, it, vi } from 'vitest';
import { ActionWatchers } from './watchers.js';

const REPLY = '0b9e6f1a-2c3d-4e5f-8a7b-6c5d4e3f2a1b';
const OTHER_REPLY = '1c0f7a2b-3d4e-4f5a-8b6c-7d8e9f0a1b2c';

const ACTION: Action = {
  id: '5b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
  tool: 'test_note',
  state: 'running',
  proposal: { title: 'Note : Courses', detail: 'Lait.' },
  args: { title: 'Courses', body: 'Lait.' },
};

describe('ActionWatchers', () => {
  it('passes a decision on to the stream of its reply while it watches, and no longer after', () => {
    const watchers = new ActionWatchers();
    const send = vi.fn();
    const stop = watchers.watch(REPLY, send);

    watchers.decided(REPLY, ACTION);
    watchers.decided(OTHER_REPLY, ACTION);
    expect(send).toHaveBeenCalledExactlyOnceWith(ACTION);

    stop();
    stop();
    watchers.decided(REPLY, ACTION);
    expect(send).toHaveBeenCalledOnce();
  });

  it('keeps the newer watcher of a reply when an older one stops late', () => {
    const watchers = new ActionWatchers();
    const older = vi.fn();
    const newer = vi.fn();
    const stopOlder = watchers.watch(REPLY, older);
    watchers.watch(REPLY, newer);
    stopOlder();
    watchers.decided(REPLY, ACTION);
    expect(older).not.toHaveBeenCalled();
    expect(newer).toHaveBeenCalledExactlyOnceWith(ACTION);
  });

  it('never fails the decision for a broken stream', () => {
    const watchers = new ActionWatchers();
    watchers.watch(REPLY, () => {
      throw new Error('stream closed');
    });
    expect(() => {
      watchers.decided(REPLY, ACTION);
    }).not.toThrow();
  });
});
