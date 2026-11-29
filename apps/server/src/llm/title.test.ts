import { MAX_TITLE_LENGTH } from '@murphy/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { startFakeLlm, type FakeLlm } from '../../test/fakeLlm.js';
import { manualTimers } from '../../test/timers.js';
import { createLlmClient, type LlmClient } from './client.js';
import { cleanTitle, fallbackTitle, generateTitle } from './title.js';

const QUESTION = 'Comment faire une tarte au citron meringuée ?';
const TIMEOUT_MS = 1_000;

/** Code points, as the API schemas count them. */
function length(value: string): number {
  return Array.from(value).length;
}

describe('fallbackTitle', () => {
  it('keeps a short message as it is', () => {
    expect(fallbackTitle('Bonjour Murphy')).toBe('Bonjour Murphy');
  });

  it('cuts a long message at 40 characters and ends it with an ellipsis', () => {
    const message = 'abcdefghij'.repeat(5);
    expect(fallbackTitle(message)).toBe(`${'abcdefghij'.repeat(4)}…`);
    expect(length(fallbackTitle(message))).toBe(41);
  });

  it('keeps a message of exactly 40 characters whole', () => {
    const message = 'abcdefghij'.repeat(4);
    expect(fallbackTitle(message)).toBe(message);
  });

  it('keeps the first line only', () => {
    expect(fallbackTitle('Première ligne\nDeuxième ligne\r\nTroisième')).toBe('Première ligne');
  });

  it('reduces runs of spaces to one', () => {
    expect(fallbackTitle('  Une   question \t avec  des espaces  ')).toBe(
      'Une question avec des espaces',
    );
  });

  it('skips the blank lines at the start', () => {
    expect(fallbackTitle('\n   \n\t\nVraie question\nsuite')).toBe('Vraie question');
  });

  it('does not end a cut title with a space before the ellipsis', () => {
    const message = `${'a'.repeat(39)} suite du message`;
    expect(fallbackTitle(message)).toBe(`${'a'.repeat(39)}…`);
  });

  it('counts characters, and never cuts an emoji in half', () => {
    const title = fallbackTitle('😀'.repeat(50));
    expect(title).toBe(`${'😀'.repeat(40)}…`);
    expect(length(title)).toBe(41);
  });

  it('gives a generic title to a message without any visible text', () => {
    expect(fallbackTitle(' \n\t ')).toBe('Nouvelle conversation');
  });
});

describe('cleanTitle', () => {
  it('keeps a valid title', () => {
    expect(cleanTitle('Recette de tarte au citron')).toBe('Recette de tarte au citron');
  });

  it.each([
    { name: 'straight quotes', raw: '"Recette de tarte"' },
    { name: 'French quotes', raw: '« Recette de tarte »' },
    { name: 'curly quotes', raw: '“Recette de tarte”' },
    { name: 'single quotes around it', raw: "'Recette de tarte'" },
  ])('removes the $name', ({ raw }) => {
    expect(cleanTitle(raw)).toBe('Recette de tarte');
  });

  it('keeps an apostrophe inside a word', () => {
    expect(cleanTitle("L'heure d'été")).toBe("L'heure d'été");
  });

  it('removes the final period', () => {
    expect(cleanTitle('Recette de tarte.')).toBe('Recette de tarte');
    expect(cleanTitle('« Recette de tarte ».')).toBe('Recette de tarte');
    expect(cleanTitle('Recette de tarte…')).toBe('Recette de tarte');
  });

  it('removes the line breaks and reduces the spaces', () => {
    expect(cleanTitle('\n  Recette   de\ntarte \r\n')).toBe('Recette de tarte');
  });

  it('accepts 6 words, refuses 7', () => {
    expect(cleanTitle('un deux trois quatre cinq six')).toBe('un deux trois quatre cinq six');
    expect(cleanTitle('un deux trois quatre cinq six sept')).toBeUndefined();
  });

  it.each(['', '   ', '\n', '""', '« »', '.', '...'])(
    'refuses a title that is empty once cleaned (%j)',
    (raw) => {
      expect(cleanTitle(raw)).toBeUndefined();
    },
  );

  it('refuses a title longer than MAX_TITLE_LENGTH', () => {
    const word = 'a'.repeat(60);
    expect(cleanTitle(`${word} ${word}`)).toBeUndefined();
  });

  it('counts the length in characters, as the API does, not in UTF-16 units', () => {
    // Six words, 120 characters with the spaces, but 235 UTF-16 units.
    const longest = [...Array.from({ length: 5 }, () => '😀'.repeat(19)), '😀'.repeat(20)].join(
      ' ',
    );
    expect(length(longest)).toBe(MAX_TITLE_LENGTH);
    expect(longest.length).toBeGreaterThan(MAX_TITLE_LENGTH);
    expect(cleanTitle(longest)).toBe(longest);
    expect(cleanTitle(`${longest}😀`)).toBeUndefined();
  });
});

interface TitleSetup {
  fake: FakeLlm;
  llm: LlmClient;
  timers: ReturnType<typeof manualTimers>;
  generate(message?: string, signal?: AbortSignal): Promise<string>;
}

/** The real model client against a fake model; the timeout runs on manual timers. */
async function setup(): Promise<TitleSetup> {
  const fake = await startFakeLlm();
  onTestFinished(() => fake.close());
  const llm = createLlmClient({
    baseUrl: fake.baseUrl,
    apiKey: 'test-api-key',
    model: 'test-model',
    idleTimeoutMs: 60_000,
  });
  const timers = manualTimers();
  return {
    fake,
    llm,
    timers,
    generate: (message = QUESTION, signal = new AbortController().signal) =>
      generateTitle(llm, message, { signal, timeoutMs: TIMEOUT_MS, timers }),
  };
}

describe('generateTitle', () => {
  it('returns the cleaned title of the model, with a single request', async () => {
    const t = await setup();
    t.fake.enqueueJson({ kind: 'json', content: '« Tarte au citron meringuée ».' });

    await expect(t.generate()).resolves.toBe('Tarte au citron meringuée');
    expect(t.fake.requests).toHaveLength(1);
    expect(t.timers.pending()).toBe(0);
  });

  it('asks for a short title in the language of the message, and sends the message', async () => {
    const t = await setup();
    await t.generate();

    const body = t.fake.requests[0]?.body as { messages: { role: string; content: string }[] };
    const instructions = body.messages.find((message) => message.role === 'system')?.content;
    expect(instructions).toContain('6 mots maximum');
    expect(instructions).toContain('sans guillemets ni ponctuation finale');
    expect(instructions).toContain('dans la langue du message');
    expect(body.messages.find((message) => message.role === 'user')?.content).toBe(QUESTION);
  });

  it('falls back when the model answers with too many words', async () => {
    const t = await setup();
    t.fake.enqueueJson({
      kind: 'json',
      content: 'Un titre bien trop long de dix mots pour être accepté',
    });

    await expect(t.generate()).resolves.toBe(fallbackTitle(QUESTION));
    expect(t.fake.requests).toHaveLength(1);
    expect(t.timers.pending()).toBe(0);
  });

  it('falls back when the model answers with an error, without retrying', async () => {
    const t = await setup();
    t.fake.enqueueJson({ kind: 'error', status: 500 });

    await expect(t.generate()).resolves.toBe(fallbackTitle(QUESTION));
    expect(t.fake.requests).toHaveLength(1);
    expect(t.timers.pending()).toBe(0);
  });

  it('falls back when the model gives no text (a reasoning-only answer)', async () => {
    const t = await setup();
    t.fake.enqueueJson({ kind: 'json', content: '' });
    await expect(t.generate()).resolves.toBe(fallbackTitle(QUESTION));

    const reasoningOnly: LlmClient = { ...t.llm, complete: () => Promise.resolve('') };
    await expect(
      generateTitle(reasoningOnly, QUESTION, {
        signal: new AbortController().signal,
        timeoutMs: TIMEOUT_MS,
        timers: t.timers,
      }),
    ).resolves.toBe(fallbackTitle(QUESTION));
    expect(t.timers.pending()).toBe(0);
  });

  it('falls back after the timeout when the model stays silent, and aborts the request', async () => {
    const t = await setup();
    t.fake.enqueueJson({ kind: 'hang' });
    let settled = false;
    const title = t.generate().finally(() => {
      settled = true;
    });
    await vi.waitFor(() => {
      expect(t.fake.requests).toHaveLength(1);
    });

    t.timers.advance(TIMEOUT_MS - 1);
    await Promise.resolve();
    expect(settled).toBe(false);
    t.timers.advance(1);
    await expect(title).resolves.toBe(fallbackTitle(QUESTION));
    await vi.waitFor(() => {
      expect(t.fake.requests[0]?.aborted).toBe(true);
    });
    expect(t.fake.requests).toHaveLength(1);
    expect(t.timers.pending()).toBe(0);
  });

  it('falls back at once when its signal is aborted, and clears its timer', async () => {
    const t = await setup();
    t.fake.enqueueJson({ kind: 'hang' });
    const controller = new AbortController();
    const title = t.generate(QUESTION, controller.signal);
    await vi.waitFor(() => {
      expect(t.fake.requests).toHaveLength(1);
    });

    controller.abort();
    await expect(title).resolves.toBe(fallbackTitle(QUESTION));
    await vi.waitFor(() => {
      expect(t.fake.requests[0]?.aborted).toBe(true);
    });
    expect(t.timers.pending()).toBe(0);
  });

  it('never throws, even when the model client throws synchronously', async () => {
    const t = await setup();
    const broken: LlmClient = {
      ...t.llm,
      complete: () => {
        throw new Error('bug');
      },
    };
    await expect(
      generateTitle(broken, QUESTION, {
        signal: new AbortController().signal,
        timeoutMs: TIMEOUT_MS,
        timers: t.timers,
      }),
    ).resolves.toBe(fallbackTitle(QUESTION));
    expect(t.timers.pending()).toBe(0);
  });

  it('uses the global timers by default', async () => {
    const t = await setup();
    t.fake.enqueueJson({ kind: 'json', content: 'Tarte au citron' });
    await expect(
      generateTitle(t.llm, QUESTION, { signal: new AbortController().signal, timeoutMs: 5_000 }),
    ).resolves.toBe('Tarte au citron');
  });
});
