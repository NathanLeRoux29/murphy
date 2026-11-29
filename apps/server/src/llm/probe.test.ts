import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../config.js';
import { closedPortUrl, startFakeLlm, type FakeLlm } from '../../test/fakeLlm.js';
import {
  formatSmokeReport,
  probeConsecutiveUserMessages,
  probeStreaming,
  probeToolCalling,
  runSmoke,
  type SmokeResults,
} from './probe.js';

const API_KEY = 'cle-de-test-murphy';
const MODEL = 'modele-de-test';
const STREAM_PROMPT = 'Réponds par le mot : pong';
const TOOL_PROMPT = "Quelle heure est-il ? Utilise l'outil get_time pour le savoir.";

let fake: FakeLlm;
const signal = new AbortController().signal;

function abortedSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
}

function configFor(baseUrl: string): Config['llm'] {
  return { baseUrl, apiKey: API_KEY, model: MODEL, idleTimeoutMs: 60_000 };
}

interface Body {
  messages: { role: string; content: string }[];
  tools?: { function: { name: string } }[];
}

function bodyOf(index: number): Body {
  return fake.requests[index]?.body as Body;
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
    expect(result.error).toBeUndefined();
    expect(result.firstTokenMs).toBeGreaterThanOrEqual(0);
    expect(result.totalMs).toBeGreaterThanOrEqual(result.firstTokenMs ?? Infinity);
    expect(bodyOf(0).messages.at(-1)).toEqual({ role: 'user', content: STREAM_PROMPT });
  });

  it('measures the first token after the model delay', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: ['po', 'ng'], firstChunkDelayMs: 30 });
    const result = await probeStreaming(configFor(fake.baseUrl), signal);
    expect(result.firstTokenMs).toBeGreaterThanOrEqual(29);
    expect(result.totalMs).toBeGreaterThanOrEqual(result.firstTokenMs ?? Infinity);
  });

  it('measures the first TEXT chunk and counts only text', async () => {
    fake.enqueueStream({
      kind: 'reasoning',
      reasoning: ['hmm', 'bon'],
      chunks: ['pong'],
      chunkDelayMs: 20,
    });
    const result = await probeStreaming(configFor(fake.baseUrl), signal);
    expect(result.chars).toBe(4);
    expect(result.firstTokenMs).toBeGreaterThanOrEqual(39);
  });

  it('reports an HTTP error with its status', async () => {
    fake.enqueueStream({ kind: 'error', status: 500 });
    expect(await probeStreaming(configFor(fake.baseUrl), signal)).toEqual({
      ok: false,
      error: 'http',
      status: 500,
    });
  });

  it('reports a network error', async () => {
    expect(await probeStreaming(configFor(await closedPortUrl()), signal)).toEqual({
      ok: false,
      error: 'network',
    });
  });

  it('reports an empty answer', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: [] });
    expect(await probeStreaming(configFor(fake.baseUrl), signal)).toEqual({
      ok: false,
      error: 'empty',
    });
  });

  it('reports an aborted call', async () => {
    expect(await probeStreaming(configFor(fake.baseUrl), abortedSignal())).toEqual({
      ok: false,
      error: 'aborted',
    });
  });
});

describe('probeToolCalling', () => {
  it('detects a call to get_time', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'get_time', arguments: '{}' });
    const result = await probeToolCalling(configFor(fake.baseUrl), signal);
    expect(result.supported).toBe(true);
    expect(bodyOf(0).tools?.map((tool) => tool.function.name)).toEqual(['get_time']);
    expect(bodyOf(0).messages).toEqual([{ role: 'user', content: TOOL_PROMPT }]);
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(fake.requests[0]?.stream).toBe(false);
  });

  it('is not supported when the model answers with text only', async () => {
    fake.enqueueJson({ kind: 'json', content: 'Il est midi.' });
    const result = await probeToolCalling(configFor(fake.baseUrl), signal);
    expect(result.supported).toBe(false);
    expect(result.error).toBeUndefined();
    expect(result.detail).not.toContain('midi');
  });

  it('is not supported when the model calls another tool', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'autre', arguments: '{}' });
    expect((await probeToolCalling(configFor(fake.baseUrl), signal)).supported).toBe(false);
  });

  it('is not supported when the call is malformed', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'get_time', arguments: '{pas du json' });
    const result = await probeToolCalling(configFor(fake.baseUrl), signal);
    expect(result.supported).toBe(false);
    expect(result.error).toBeUndefined();
  });

  it('explains a 400 on the tools request', async () => {
    fake.enqueueJson({ kind: 'error', status: 400 });
    const result = await probeToolCalling(configFor(fake.baseUrl), signal);
    expect(result).toMatchObject({ supported: false, error: 'http', status: 400 });
    expect(result.detail).toBe(
      "le serveur du modèle a refusé la requête avec outils (HTTP 400) ; les appels d'outils n'y sont probablement pas activés.",
    );
  });

  it('sends exactly one request on a 500', async () => {
    fake.enqueueJson({ kind: 'error', status: 500 });
    const result = await probeToolCalling(configFor(fake.baseUrl), signal);
    expect(result).toMatchObject({ supported: false, error: 'http', status: 500 });
    expect(fake.requests).toHaveLength(1);
  });

  it('reports a network failure without leaking the address', async () => {
    const url = await closedPortUrl();
    const result = await probeToolCalling(configFor(url), signal);
    expect(result).toMatchObject({ supported: false, error: 'network' });
    expect(JSON.stringify(result)).not.toContain(new URL(url).host);
  });

  it('reports an aborted call as undetermined', async () => {
    const result = await probeToolCalling(configFor(fake.baseUrl), abortedSignal());
    expect(result).toMatchObject({ supported: false, error: 'aborted' });
    expect(formatSmokeReport(report({ toolCalling: result }), MODEL)).toContain(
      "Appels d'outils (informatif) : NON DÉTERMINÉ : délai dépassé.",
    );
  });
});

describe('probeConsecutiveUserMessages', () => {
  it('succeeds and sends two consecutive user messages', async () => {
    expect(await probeConsecutiveUserMessages(configFor(fake.baseUrl), signal)).toEqual({
      ok: true,
    });
    expect(bodyOf(0).messages.map((message) => message.role)).toEqual(['system', 'user', 'user']);
  });

  it('reports a 400', async () => {
    fake.enqueueStream({ kind: 'error', status: 400 });
    expect(await probeConsecutiveUserMessages(configFor(fake.baseUrl), signal)).toEqual({
      ok: false,
      error: 'http',
      status: 400,
    });
  });

  it('reports an aborted call', async () => {
    expect(await probeConsecutiveUserMessages(configFor(fake.baseUrl), abortedSignal())).toEqual({
      ok: false,
      error: 'aborted',
    });
  });

  it('reports an empty answer', async () => {
    fake.enqueueStream({ kind: 'stream', chunks: [] });
    expect(await probeConsecutiveUserMessages(configFor(fake.baseUrl), signal)).toEqual({
      ok: false,
      error: 'empty',
    });
  });
});

describe('runSmoke', () => {
  it('runs the three probes', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'get_time', arguments: '{}' });
    const results = await runSmoke(configFor(fake.baseUrl), { timeoutMs: 5000 });
    expect(results.streaming.ok).toBe(true);
    expect(results.toolCalling.supported).toBe(true);
    expect(results.consecutiveUsers.ok).toBe(true);
    expect(fake.requests).toHaveLength(3);
  });

  it('gives each probe its own timeout', async () => {
    fake.enqueueStream({ kind: 'hang' });
    const results = await runSmoke(configFor(fake.baseUrl), { timeoutMs: 150 });
    expect(results.streaming).toEqual({ ok: false, error: 'aborted' });
    expect(results.toolCalling.error).toBeUndefined();
    expect(results.consecutiveUsers).toEqual({ ok: true });
    expect(fake.requests).toHaveLength(3);
  });
});

function report(overrides: Partial<SmokeResults> = {}): SmokeResults {
  return {
    streaming: { ok: true, firstTokenMs: 120, totalMs: 800, chars: 4 },
    toolCalling: { supported: true, detail: "Le modèle a appelé l'outil get_time." },
    consecutiveUsers: { ok: true },
    ...overrides,
  };
}

const NOTE = "Remarque : ce test vérifie les appels d'outils sans streaming.";

describe('formatSmokeReport', () => {
  it('formats the success case exactly', () => {
    expect(formatSmokeReport(report(), MODEL)).toBe(
      [
        `Test contre le modèle « ${MODEL} »`,
        'Streaming : OK, premier mot après 120 ms, réponse complète en 800 ms (4 caractères)',
        "Appels d'outils (informatif) : OUI : Le modèle a appelé l'outil get_time.",
        'Messages utilisateur consécutifs (informatif) : ACCEPTÉ',
        NOTE,
      ].join('\n'),
    );
  });

  it.each([
    [{ ok: false, error: 'http', status: 401 } as const, 'ÉCHEC (erreur HTTP 401)'],
    [{ ok: false, error: 'http' } as const, 'ÉCHEC (erreur HTTP)'],
    [{ ok: false, error: 'network' } as const, 'ÉCHEC (réseau ou réponse invalide)'],
    [{ ok: false, error: 'aborted' } as const, 'ÉCHEC (délai dépassé)'],
    [{ ok: false, error: 'empty' } as const, 'ÉCHEC (réponse vide)'],
  ])('formats a streaming failure %j', (streaming, text) => {
    const lines = formatSmokeReport(report({ streaming }), MODEL).split('\n');
    expect(lines[1]).toBe(`Streaming : ${text}`);
  });

  it('formats the tool verdicts', () => {
    const line = (toolCalling: SmokeResults['toolCalling']): string | undefined =>
      formatSmokeReport(report({ toolCalling }), MODEL).split('\n')[2];
    expect(line({ supported: false, detail: "Pas d'appel." })).toBe(
      "Appels d'outils (informatif) : NON : Pas d'appel.",
    );
    expect(
      line({
        supported: false,
        detail:
          "le serveur du modèle a refusé la requête avec outils (HTTP 400) ; les appels d'outils n'y sont probablement pas activés.",
        error: 'http',
        status: 400,
      }),
    ).toBe(
      "Appels d'outils (informatif) : NON : le serveur du modèle a refusé la requête avec outils (HTTP 400) ; les appels d'outils n'y sont probablement pas activés.",
    );
    expect(line({ supported: false, detail: 'x', error: 'http', status: 500 })).toBe(
      "Appels d'outils (informatif) : NON DÉTERMINÉ : erreur HTTP 500.",
    );
    expect(line({ supported: false, detail: 'x', error: 'network' })).toBe(
      "Appels d'outils (informatif) : NON DÉTERMINÉ : réseau ou réponse invalide.",
    );
  });

  it('formats the consecutive users verdicts', () => {
    const line = (consecutiveUsers: SmokeResults['consecutiveUsers']): string | undefined =>
      formatSmokeReport(report({ consecutiveUsers }), MODEL).split('\n')[3];
    const prefix = 'Messages utilisateur consécutifs (informatif) : ';
    expect(line({ ok: false, error: 'http', status: 400 })).toBe(
      `${prefix}REFUSÉ (erreur HTTP 400)`,
    );
    expect(line({ ok: false, error: 'network' })).toBe(
      `${prefix}NON DÉTERMINÉ (réseau ou réponse invalide)`,
    );
    expect(line({ ok: false, error: 'aborted' })).toBe(`${prefix}NON DÉTERMINÉ (délai dépassé)`);
  });

  it('has one line per probe, the model line and the final note', () => {
    const lines = formatSmokeReport(report(), MODEL).split('\n');
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)).toBe(NOTE);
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
    const text = formatSmokeReport(live, config.model);
    for (const secret of [config.baseUrl, new URL(config.baseUrl).host, API_KEY, '127.0.0.1']) {
      expect(text).not.toContain(secret);
    }
  });
});
