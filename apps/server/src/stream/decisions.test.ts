import { getEventListeners } from 'node:events';
import { describe, expect, it } from 'vitest';
import { manualTimers } from '../../test/timers.js';
import { PendingDecisions } from './decisions.js';

const CONVERSATION = '00000000-0000-4000-8000-000000000001';
const OTHER_CONVERSATION = '00000000-0000-4000-8000-000000000002';
const ACTION = '00000000-0000-4000-8000-00000000000a';
const OTHER_ACTION = '00000000-0000-4000-8000-00000000000b';
const TIMEOUT_MS = 1000;

function setup() {
  const timers = manualTimers();
  const decisions = new PendingDecisions(timers, TIMEOUT_MS);
  const controller = new AbortController();
  return { timers, decisions, controller };
}

/** Whether the promise has settled, and how, once the pending callbacks have run. */
async function state<T>(promise: Promise<T>): Promise<{ value: T } | 'pending'> {
  const pending = Symbol('pending');
  const value = await Promise.race([promise, Promise.resolve(pending)]);
  return value === pending ? 'pending' : { value: value as T };
}

describe('PendingDecisions', () => {
  it.each([true, false])(
    'gives the decision %s to the reply waiting for it, once',
    async (approved) => {
      const { decisions, controller, timers } = setup();
      const decision = decisions.wait(CONVERSATION, ACTION, controller.signal);
      expect(await state(decision)).toBe('pending');

      expect(decisions.decide(CONVERSATION, ACTION, approved)).toBe(true);
      expect(await decision).toBe(approved);
      // Already decided: a second decision has no effect.
      expect(decisions.decide(CONVERSATION, ACTION, !approved)).toBe(false);
      expect(timers.pending()).toBe(0);
      expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
    },
  );

  it('refuses a decision for an unknown action, or for the action of another conversation', async () => {
    const { decisions, controller } = setup();
    const decision = decisions.wait(CONVERSATION, ACTION, controller.signal);

    expect(decisions.decide(CONVERSATION, OTHER_ACTION, true)).toBe(false);
    expect(decisions.decide(OTHER_CONVERSATION, ACTION, true)).toBe(false);
    expect(await state(decision)).toBe('pending');

    expect(decisions.decide(CONVERSATION, ACTION, true)).toBe(true);
    expect(await decision).toBe(true);
  });

  it('lets exactly one of two decisions for the same action win', async () => {
    const { decisions, controller } = setup();
    const decision = decisions.wait(CONVERSATION, ACTION, controller.signal);
    const results = [
      decisions.decide(CONVERSATION, ACTION, false),
      decisions.decide(CONVERSATION, ACTION, true),
    ];
    expect(results).toEqual([true, false]);
    expect(await decision).toBe(false);
  });

  it('settles as not approved when the reply is aborted, and forgets the action', async () => {
    const { decisions, controller, timers } = setup();
    const decision = decisions.wait(CONVERSATION, ACTION, controller.signal);
    controller.abort();

    expect(await decision).toBe(false);
    expect(decisions.decide(CONVERSATION, ACTION, true)).toBe(false);
    expect(timers.pending()).toBe(0);
  });

  it('settles at once as not approved for a reply already aborted, without waiting', async () => {
    const { decisions, timers } = setup();
    const decision = decisions.wait(CONVERSATION, ACTION, AbortSignal.abort());

    expect(await decision).toBe(false);
    expect(decisions.decide(CONVERSATION, ACTION, true)).toBe(false);
    expect(timers.pending()).toBe(0);
  });

  it('settles as not approved when the owner does not decide in time, and forgets the action', async () => {
    const { decisions, controller, timers } = setup();
    const decision = decisions.wait(CONVERSATION, ACTION, controller.signal);
    timers.advance(TIMEOUT_MS - 1);
    expect(await state(decision)).toBe('pending');

    timers.advance(1);
    expect(await decision).toBe(false);
    expect(decisions.decide(CONVERSATION, ACTION, true)).toBe(false);
    expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
  });

  it('keeps the actions of each conversation apart', async () => {
    const { decisions, controller } = setup();
    const first = decisions.wait(CONVERSATION, ACTION, controller.signal);
    const second = decisions.wait(OTHER_CONVERSATION, ACTION, controller.signal);

    expect(decisions.decide(OTHER_CONVERSATION, ACTION, true)).toBe(true);
    expect(await second).toBe(true);
    expect(await state(first)).toBe('pending');
    controller.abort();
    expect(await first).toBe(false);
  });

  it('refuses to wait twice for the same action: its id must be new', () => {
    const { decisions, controller } = setup();
    void decisions.wait(CONVERSATION, ACTION, controller.signal);
    expect(() => decisions.wait(CONVERSATION, ACTION, controller.signal)).toThrow(
      'Action already pending',
    );
  });
});
