import { encodeStreamEvent, type StreamEvent } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { readSse } from './helpers.js';

const START: StreamEvent = {
  type: 'start',
  userMessageId: '00000000-0000-4000-8000-000000000001',
  assistantMessageId: '00000000-0000-4000-8000-000000000002',
};
const DELTA: StreamEvent = { type: 'delta', text: 'Bonjour' };

describe('readSse', () => {
  it('keeps the last event of a stream cut before its closing blank line', async () => {
    const last = encodeStreamEvent(DELTA).replace(/\n\n$/, '');
    expect(last.endsWith('\n')).toBe(false);
    const response = new Response(`${encodeStreamEvent(START)}${last}`);
    expect(await readSse(response)).toEqual([START, DELTA]);
  });
});
