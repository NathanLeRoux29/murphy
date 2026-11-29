import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../config.js';
import { closedPortUrl, startFakeLlm, type FakeLlm } from '../../test/fakeLlm.js';
import {
  formatSmokeReport,
  probeConsecutiveUserMessages,
  probeStreaming,
  probeToolCalling,
} from './probe.js';

const API_KEY = 'cle-de-test-murphy';
const MODEL = 'modele-de-test';

let fake: FakeLlm;
const signal = new AbortController().signal;

function configFor(baseUrl: string): Config['llm'] {
  return { baseUrl, apiKey: API_KEY, model: MODEL, idleTimeoutMs: 60_000 };
}

beforeEach(async () => {
  fake = await startFakeLlm();
});

afterEach(async () => {
  await fake.close();
});

describe('probeStreaming', () => {
  it('measures a successful stream', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['po', 'ng'] });
    const result = await probeStreaming(configFor(fake.baseUrl), signal);
    expect(result.ok).toBe(true);
    expect(result.chars).toBe(4);
    expect(result.firstTokenMs).toBeTypeOf('number');
    expect(result.totalMs).toBeTypeOf('number');
    expect(result.error).toBeUndefined();
  });

  it('reports an HTTP error', async () => {
    fake.enqueueStream({ kind: 'error', status: 500 });
    const result = await probeStreaming(configFor(fake.baseUrl), signal);
    expect(result).toEqual({ ok: false, error: 'http' });
  });

  it('reports a network error', async () => {
    const result = await probeStreaming(configFor(await closedPortUrl()), signal);
    expect(result).toEqual({ ok: false, error: 'network' });
  });
});

describe('probeToolCalling', () => {
  it('detects a call to get_time', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'get_time', arguments: '{}' });
    const result = await probeToolCalling(configFor(fake.baseUrl), signal);
    expect(result.supported).toBe(true);
    const body = fake.requests[0]?.body as { tools?: { function: { name: string } }[] };
    expect(body.tools?.map((tool) => tool.function.name)).toEqual(['get_time']);
  });

  it('is not supported when the model answers with text only', async () => {
    fake.enqueueJson({ kind: 'json', content: 'Il est midi.' });
    const result = await probeToolCalling(configFor(fake.baseUrl), signal);
    expect(result.supported).toBe(false);
    expect(result.detail).not.toContain('midi');
  });

  it('is not supported when the model calls another tool', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'autre', arguments: '{}' });
    const result = await probeToolCalling(configFor(fake.baseUrl), signal);
    expect(result.supported).toBe(false);
  });

  it('explains a 400 on the tools request', async () => {
    fake.enqueueJson({ kind: 'error', status: 400 });
    const result = await probeToolCalling(configFor(fake.baseUrl), signal);
    expect(result.supported).toBe(false);
    expect(result.detail).toContain('a refusé la requête avec outils');
  });

  it('explains a network failure without leaking the address', async () => {
    const url = await closedPortUrl();
    const result = await probeToolCalling(configFor(url), signal);
    expect(result.supported).toBe(false);
    expect(result.detail).not.toContain(new URL(url).host);
  });
});

describe('probeConsecutiveUserMessages', () => {
  it('succeeds and sends two consecutive user messages', async () => {
    const result = await probeConsecutiveUserMessages(configFor(fake.baseUrl), signal);
    expect(result).toEqual({ ok: true });
    const body = fake.requests[0]?.body as { messages: { role: string }[] };
    expect(body.messages.map((message) => message.role)).toEqual(['system', 'user', 'user']);
  });

  it('reports a 400', async () => {
    fake.enqueueStream({ kind: 'error', status: 400 });
    const result = await probeConsecutiveUserMessages(configFor(fake.baseUrl), signal);
    expect(result).toEqual({ ok: false, error: 'http', status: 400 });
  });
});

describe('formatSmokeReport', () => {
  const results = {
    streaming: { ok: true, firstTokenMs: 120, totalMs: 800, chars: 4 },
    toolCalling: { supported: true, detail: 'Le modèle a appelé get_time.' },
    consecutiveUsers: { ok: false, error: 'http' as const, status: 400 },
  };

  it('prints one line per probe with timings and the model id', () => {
    const lines = formatSmokeReport(results, MODEL).split('\n');
    expect(lines.join('\n')).toContain(MODEL);
    expect(lines.filter((line) => line.includes('Streaming'))).toHaveLength(1);
    expect(lines.join('\n')).toContain('120 ms');
    expect(lines.join('\n')).toContain('800 ms');
    expect(lines.join('\n')).toContain('400');
  });

  it('reports a failing stream', () => {
    const report = formatSmokeReport(
      { ...results, streaming: { ok: false, error: 'network' } },
      MODEL,
    );
    expect(report).toContain('network');
  });

  it('never contains the base URL, the host or the key', async () => {
    const config = configFor(fake.baseUrl);
    fake.enqueueStream({ kind: 'error', status: 500 });
    fake.enqueueJson({ kind: 'error', status: 400 });
    const live = {
      streaming: await probeStreaming(config, signal),
      toolCalling: await probeToolCalling(config, signal),
      consecutiveUsers: await probeConsecutiveUserMessages(config, signal),
    };
    const report = formatSmokeReport(live, config.model);
    const host = new URL(config.baseUrl).host;
    for (const secret of [config.baseUrl, host, config.apiKey, '127.0.0.1']) {
      expect(report).not.toContain(secret);
    }
  });
});
