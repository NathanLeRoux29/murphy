import { ReadableStream } from 'node:stream/web';
import { describe, expect, it } from 'vitest';

import { readAtMost } from './boundedBody.js';

const encoder = new TextEncoder();

/** A body in `chunks`, and whether its reader cancelled it. */
function body(chunks: string[], { endless = false } = {}) {
  const state = { cancelled: false, pulled: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[state.pulled];
      state.pulled += 1;
      if (chunk !== undefined) controller.enqueue(encoder.encode(chunk));
      else if (endless) controller.enqueue(encoder.encode('x'));
      else controller.close();
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

function text(bytes: Uint8Array | null): string | null {
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

describe('readAtMost', () => {
  it('gives the whole body, its chunks put together', async () => {
    const { stream } = body(['cr', 'ê', 'pes']);
    expect(text(await readAtMost(stream.getReader(), 100))).toBe('crêpes');
  });

  it('gives a body of exactly the limit', async () => {
    const { stream } = body(['abc', 'de']);
    expect(text(await readAtMost(stream.getReader(), 5))).toBe('abcde');
  });

  it('gives nothing for a body past the limit, and cancels it without reading on', async () => {
    const { stream, state } = body(['abc', 'def'], { endless: true });
    expect(await readAtMost(stream.getReader(), 5)).toBeNull();
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThan(5);
  });

  it('gives an empty body for none', async () => {
    expect(text(await readAtMost(undefined, 5))).toBe('');
  });
});
