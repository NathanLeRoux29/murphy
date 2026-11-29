import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import type { FakeLlm } from '../test/fakeLlm.js';
import { MODEL, sseEvents, startTestServer, type TestServer } from '../test/helpers.js';

const BASELINE_WARMUPS = 20;
const BASELINE_RUNS = 50;
const SEND_WARMUPS = 20;
const SENDS = 100;
/** The design's requirement: Murphy adds less than 50 ms before the first word. */
const MAX_MEDIAN_OVERHEAD_MS = 50;
/** High enough that the rate limit never refuses one of the ~240 requests of a run. */
const RATE_LIMIT_MAX = 100_000;

const QUESTION = 'Quelle heure est-il ?';
/** The fake answers at once: whatever comes on top of its own delay is Murphy's. */
const ANSWER: Parameters<FakeLlm['enqueueStream']>[0] = {
  kind: 'stream',
  chunks: ['Il est ', 'midi.'],
};

function valueAt(sorted: readonly number[], index: number): number {
  const value = sorted[index];
  if (value === undefined) throw new Error('No measurement at this rank.');
  return value;
}

function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? valueAt(sorted, middle)
    : (valueAt(sorted, middle - 1) + valueAt(sorted, middle)) / 2;
}

/** Nearest-rank percentile of an ascending list. */
function percentile(sorted: readonly number[], rank: number): number {
  return valueAt(sorted, Math.max(0, Math.ceil((rank / 100) * sorted.length) - 1));
}

function ascending(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

function ms(value: number): string {
  return `${value.toFixed(1)} ms`;
}

/** Time from the request to the fake's first data line, the stream then read to its end. */
async function fakeFirstChunkMs(fake: FakeLlm): Promise<number> {
  fake.enqueueStream(ANSWER);
  const started = performance.now();
  const response = await fetch(`${fake.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      stream: true,
      messages: [{ role: 'user', content: QUESTION }],
    }),
  });
  expect(response.status).toBe(200);
  if (response.body === null) throw new Error('The fake answered without a body.');
  const decoder = new TextDecoder();
  let text = '';
  let elapsed: number | undefined;
  for await (const chunk of response.body as ReadableStream<Uint8Array>) {
    text += decoder.decode(chunk, { stream: true });
    if (elapsed === undefined && text.includes('data: ')) elapsed = performance.now() - started;
  }
  if (elapsed === undefined) throw new Error('The fake sent no data line.');
  return elapsed;
}

/** Time from the send to the first `delta`, in a new conversation; the stream is read to its end. */
async function firstDeltaMs(server: TestServer): Promise<number> {
  const created = await fetch(`${server.url}/conversations`, {
    method: 'POST',
    headers: server.authHeaders,
  });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };
  server.fake.enqueueStream(ANSWER);

  const started = performance.now();
  const response = await fetch(`${server.url}/conversations/${id}/messages`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ content: QUESTION }),
  });
  // Neither a 409 (reply in progress) nor a 429 (rate limit): every send is measured.
  expect(response.status).toBe(200);
  let elapsed: number | undefined;
  const types: string[] = [];
  for await (const event of sseEvents(response)) {
    if (event.type === 'delta') elapsed ??= performance.now() - started;
    types.push(event.type);
  }
  expect(types[0]).toBe('start');
  expect(types).toContain('delta');
  expect(types).toContain('done');
  expect(types).not.toContain('error');
  if (elapsed === undefined) throw new Error('The reply had no delta.');
  return elapsed;
}

describe('delay Murphy adds before the first word', () => {
  // Shared CI runners are noisy: one retry before calling it a regression.
  it('keeps the median under 50 ms', { retry: 1 }, async ({ annotate }) => {
    const server = await startTestServer({ options: { rateLimitMax: RATE_LIMIT_MAX } });

    for (let i = 0; i < BASELINE_WARMUPS; i += 1) await fakeFirstChunkMs(server.fake);
    const baselineRuns: number[] = [];
    for (let i = 0; i < BASELINE_RUNS; i += 1)
      baselineRuns.push(await fakeFirstChunkMs(server.fake));
    const baseline = median(ascending(baselineRuns));

    for (let i = 0; i < SEND_WARMUPS; i += 1) await firstDeltaMs(server);
    const overheads: number[] = [];
    for (let i = 0; i < SENDS; i += 1) overheads.push((await firstDeltaMs(server)) - baseline);

    const sorted = ascending(overheads);
    const overhead = median(sorted);
    const summary =
      `Délai ajouté avant le premier mot (${String(SENDS)} envois) : ` +
      `médiane ${ms(overhead)}, p95 ${ms(percentile(sorted, 95))}, ` +
      `max ${ms(valueAt(sorted, sorted.length - 1))} ` +
      `(premier morceau du faux modèle en direct : ${ms(baseline)}).`;
    process.stdout.write(`${summary}\n`);
    await annotate(summary);

    expect(overhead).toBeLessThan(MAX_MEDIAN_OVERHEAD_MS);
  });
});
