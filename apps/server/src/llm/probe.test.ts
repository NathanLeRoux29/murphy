import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../config.js';
import { closedPortUrl, startFakeLlm, type FakeLlm } from '../../test/fakeLlm.js';
import { createLlmClient } from './client.js';
import {
  formatSmokeReport,
  formatTitleLine,
  parseSmokeOptions,
  probeConsecutiveUserMessages,
  probeStreaming,
  probeTitle,
  probeTitles,
  probeToolCalling,
  runSmoke,
  SmokeOptionsError,
  summarizeTitleRuns,
  type SmokeResults,
  type TitleRun,
} from './probe.js';
import { generateTitle, TITLE_TIMEOUT_MS } from './title.js';

const API_KEY = 'cle-de-test-murphy';
const MODEL = 'modele-de-test';
const STREAM_PROMPT = 'Réponds par le mot : pong';
const TITLE_QUESTION = 'Comment faire une tarte au citron meringuée ?';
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
    titles: [],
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
    fake.enqueueJson({ kind: 'error', status: 400 }, { kind: 'error', status: 500 });
    const live = {
      streaming: await probeStreaming(config, signal),
      toolCalling: await probeToolCalling(config, signal),
      consecutiveUsers: await probeConsecutiveUserMessages(config, signal),
      titles: [{ runs: [await probeTitle(config, signal)] }],
    };
    const text = formatSmokeReport(live, config.model);
    for (const secret of [config.baseUrl, new URL(config.baseUrl).host, API_KEY, '127.0.0.1']) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('probeTitle', () => {
  it('sends the very request of the app, and returns the cleaned title with its duration', async () => {
    fake.enqueueJson({ kind: 'json', content: '« Tarte au citron meringuée ».' });
    const run = await probeTitle(configFor(fake.baseUrl), signal, 'chat_template_kwargs');
    expect(run).toMatchObject({ outcome: 'title', title: 'Tarte au citron meringuée' });
    expect(run.ms).toBeGreaterThanOrEqual(0);

    await generateTitle(createLlmClient(configFor(fake.baseUrl)), TITLE_QUESTION, {
      signal,
      timeoutMs: 5000,
    });
    expect(fake.requests).toHaveLength(2);
    expect(bodyOf(0)).toEqual(bodyOf(1));
    expect(fake.requests[0]?.stream).toBe(false);
  });

  it('reports an answer without text (reasoning only) as empty', async () => {
    fake.enqueueJson({ kind: 'json', content: '' }, { kind: 'json', content: ' \n ' });
    expect(await probeTitle(configFor(fake.baseUrl), signal)).toMatchObject({ outcome: 'empty' });
    expect(await probeTitle(configFor(fake.baseUrl), signal)).toMatchObject({ outcome: 'empty' });
  });

  it('reports a text that makes no title as unusable', async () => {
    fake.enqueueJson({ kind: 'json', content: 'un titre bien trop long de plus de six mots' });
    expect(await probeTitle(configFor(fake.baseUrl), signal)).toMatchObject({
      outcome: 'unusable',
    });
  });

  it('reports a failed request with its error', async () => {
    fake.enqueueJson({ kind: 'error', status: 400 });
    expect(await probeTitle(configFor(fake.baseUrl), signal)).toMatchObject({
      outcome: 'failed',
      error: 'http',
      status: 400,
    });
    expect(await probeTitle(configFor(fake.baseUrl), abortedSignal())).toMatchObject({
      outcome: 'failed',
      error: 'aborted',
    });
  });

  it.each([
    ['chat_template_kwargs', { chat_template_kwargs: { enable_thinking: false } }],
    ['thinking', { thinking: { type: 'disabled' } }],
    ['reasoning_effort', { reasoning_effort: 'none' }],
  ] as const)('adds the field that turns the reasoning off: %s', async (noThinking, field) => {
    await probeTitle(configFor(fake.baseUrl), signal, noThinking);
    expect(bodyOf(0)).toMatchObject(field);
    expect(Object.keys(bodyOf(0)).sort()).toEqual(
      ['messages', 'model', ...Object.keys(field)].sort(),
    );
  });

  it('adds no field by default', async () => {
    await probeTitle(configFor(fake.baseUrl), signal);
    expect(Object.keys(bodyOf(0)).sort()).toEqual(['messages', 'model']);
  });
});

describe('probeTitles', () => {
  it('runs the given number of requests, one after the other', async () => {
    fake.enqueueJson(
      { kind: 'json', content: 'Tarte au citron' },
      { kind: 'json', content: '' },
      { kind: 'error', status: 500 },
    );
    const runs = await probeTitles(configFor(fake.baseUrl), { runs: 3, timeoutMs: 5000 });
    expect(runs.map((run) => run.outcome)).toEqual(['title', 'empty', 'failed']);
    expect(fake.requests).toHaveLength(3);
  });

  it('gives each request its own timeout', async () => {
    fake.enqueueJson({ kind: 'hang' });
    const runs = await probeTitles(configFor(fake.baseUrl), { runs: 2, timeoutMs: 150 });
    expect(runs.map((run) => run.outcome)).toEqual(['failed', 'title']);
    expect(runs[0]).toMatchObject({ error: 'aborted' });
  });

  it('turns the reasoning off on every request when asked', async () => {
    await probeTitles(configFor(fake.baseUrl), {
      runs: 2,
      timeoutMs: 5000,
      noThinking: 'reasoning_effort',
    });
    expect(bodyOf(0)).toMatchObject({ reasoning_effort: 'none' });
    expect(bodyOf(1)).toMatchObject({ reasoning_effort: 'none' });
  });
});

const title = (ms: number, text = 'Tarte'): TitleRun => ({ outcome: 'title', ms, title: text });

describe('summarizeTitleRuns', () => {
  it('counts each outcome, and takes the median and the max over the answered requests', () => {
    expect(
      summarizeTitleRuns(
        [
          title(1200, 'Tarte au citron'),
          { outcome: 'empty', ms: 9000 },
          title(800, 'Autre'),
          { outcome: 'unusable', ms: 400 },
          { outcome: 'failed', ms: 40_000, error: 'aborted' },
        ],
        15_000,
      ),
    ).toEqual({
      runs: 5,
      titles: 2,
      empty: 1,
      unusable: 1,
      failed: 1,
      failures: ['délai dépassé'],
      medianMs: 1000,
      maxMs: 9000,
      slow: 0,
      example: 'Tarte au citron',
    });
  });

  it('takes the middle duration for an odd count', () => {
    expect(summarizeTitleRuns([title(300), title(100), title(200)], 15_000).medianMs).toBe(200);
  });

  it('rounds the median of an even count', () => {
    expect(summarizeTitleRuns([title(100), title(201)], 15_000).medianMs).toBe(151);
  });

  it('counts the answers slower than the limit of the app', () => {
    const summary = summarizeTitleRuns(
      [title(15_000), title(15_001), { outcome: 'empty', ms: 20_000 }],
      15_000,
    );
    expect(summary.slow).toBe(2);
  });

  it('lists each failure reason once, in order of appearance', () => {
    const summary = summarizeTitleRuns(
      [
        { outcome: 'failed', ms: 5, error: 'http', status: 400 },
        { outcome: 'failed', ms: 5, error: 'network' },
        { outcome: 'failed', ms: 5, error: 'http', status: 400 },
      ],
      15_000,
    );
    expect(summary.failures).toEqual(['erreur HTTP 400', 'réseau ou réponse invalide']);
    expect(summary.failed).toBe(3);
  });

  it('has no duration and no example when nothing was answered', () => {
    const summary = summarizeTitleRuns([{ outcome: 'failed', ms: 5, error: 'network' }], 15_000);
    expect(summary.medianMs).toBeUndefined();
    expect(summary.maxMs).toBeUndefined();
    expect(summary.example).toBeUndefined();
  });
});

describe('formatTitleLine', () => {
  it('formats a series exactly', () => {
    const runs: TitleRun[] = [
      title(1200, 'Tarte au citron'),
      { outcome: 'empty', ms: 16_000 },
      title(800),
      { outcome: 'failed', ms: 3, error: 'http', status: 400 },
    ];
    expect(formatTitleLine({ runs }, 15_000)).toBe(
      "Titres (informatif, 4 essais) : médiane 1200 ms, max 16000 ms ; vides (raisonnement seul) : 1/4 ; inutilisables : 0/4 ; échecs : 1/4 (erreur HTTP 400) ; plus lents que le délai de l'appli (15 s) : 1/4 ; exemple : « Tarte au citron »",
    );
  });

  it('names the field of a series without reasoning, and says when nothing was answered', () => {
    const runs: TitleRun[] = [{ outcome: 'failed', ms: 3, error: 'http', status: 400 }];
    expect(formatTitleLine({ runs, noThinking: 'chat_template_kwargs' }, 15_000)).toBe(
      "Titres sans réflexion, par chat_template_kwargs (informatif, 1 essai) : aucune réponse ; vides (raisonnement seul) : 0/1 ; inutilisables : 0/1 ; échecs : 1/1 (erreur HTTP 400) ; plus lents que le délai de l'appli (15 s) : 0/1",
    );
  });
});

describe('parseSmokeOptions', () => {
  it('runs 5 title requests, with the reasoning, by default', () => {
    expect(parseSmokeOptions([])).toEqual({ titleRuns: 5 });
  });

  it('reads the number of title requests and the field that turns the reasoning off', () => {
    expect(parseSmokeOptions(['--titles=12', '--no-thinking=chat_template_kwargs'])).toEqual({
      titleRuns: 12,
      noThinking: 'chat_template_kwargs',
    });
    expect(parseSmokeOptions(['--titles', '0', '--no-thinking', 'thinking'])).toEqual({
      titleRuns: 0,
      noThinking: 'thinking',
    });
  });

  it('skips the « -- » that pnpm passes on before the options', () => {
    expect(parseSmokeOptions(['--', '--titles=3'])).toEqual({ titleRuns: 3 });
  });

  it.each([
    ['--titles=abc'],
    ['--titles=-1'],
    ['--titles=2.5'],
    ['--titles=51'],
    ['--titles='],
    ['--no-thinking=enable_thinking'],
    ['--inconnue'],
    ['de-trop'],
  ])('refuses %s with a message in French', (argument) => {
    expect(() => parseSmokeOptions([argument])).toThrow(SmokeOptionsError);
  });
});

describe('runSmoke with titles', () => {
  it('runs the title series after the three probes, then the series without reasoning', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'get_time', arguments: '{}' });
    const results = await runSmoke(configFor(fake.baseUrl), {
      timeoutMs: 5000,
      titleRuns: 2,
      noThinking: 'thinking',
    });
    expect(results.titles).toHaveLength(2);
    expect(results.titles[0]?.noThinking).toBeUndefined();
    expect(results.titles[0]?.runs).toHaveLength(2);
    expect(results.titles[1]?.noThinking).toBe('thinking');
    expect(fake.requests).toHaveLength(7);
    expect(bodyOf(4)).not.toHaveProperty('thinking');
    expect(bodyOf(6)).toMatchObject({ thinking: { type: 'disabled' } });
  });

  it('runs no title request when asked for none', async () => {
    fake.enqueueJson({ kind: 'toolCall', name: 'get_time', arguments: '{}' });
    const results = await runSmoke(configFor(fake.baseUrl), { timeoutMs: 5000, titleRuns: 0 });
    expect(results.titles).toEqual([]);
    expect(fake.requests).toHaveLength(3);
  });

  it('prints one line per series before the final note, with the limit of the app', () => {
    const lines = formatSmokeReport(
      report({ titles: [{ runs: [title(500)] }, { runs: [title(400)], noThinking: 'thinking' }] }),
      MODEL,
    ).split('\n');
    expect(lines).toHaveLength(7);
    expect(lines[4]).toBe(formatTitleLine({ runs: [title(500)] }, TITLE_TIMEOUT_MS));
    expect(lines[5]).toMatch(/^Titres sans réflexion, par thinking /);
    expect(lines[6]).toBe(NOTE);
  });
});
