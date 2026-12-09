import {
  apiErrorSchema,
  GREETINGS_PER_PERIOD,
  GREETING_PERIODS,
  greetingsResponseSchema,
} from '@murphy/shared';
import { describe, expect, it, vi } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';
import { utcDate } from '../greetings/dates.js';
import type { LlmClient } from '../llm/client.js';

/** 2026-12-07T09:30:00.000Z: the clock of the database, and so of the route, is fixed. */
const NOW = Date.UTC(2026, 11, 7, 9, 30);
const TODAY = utcDate(NOW);

const dayOffset = (days: number): string =>
  utcDate(Date.parse(`${TODAY}T00:00:00Z`) + days * 24 * 60 * 60 * 1000);

/** A valid batch as the model would answer it. */
function batchJson(prefix: string): string {
  return JSON.stringify({
    greetings: GREETING_PERIODS.flatMap((period, periodIndex) =>
      Array.from({ length: GREETINGS_PER_PERIOD }, (_, index) => ({
        period,
        title: `${prefix} ${String(periodIndex)}.${String(index)}`,
        subtitle: `Sous-titre ${String(periodIndex)}.${String(index)}`,
      })),
    ),
  });
}

/** A model that answers nothing until the test does, remembering every prompt. */
function pendingLlm(): {
  llm: LlmClient;
  prompts: string[];
  respond(text: string): void;
} {
  const prompts: string[] = [];
  let resolve: ((text: string) => void) | undefined;
  const llm: LlmClient = {
    // eslint-disable-next-line @typescript-eslint/require-await, require-yield
    async *streamChat() {
      return;
    },
    complete(input) {
      prompts.push(input.prompt);
      return new Promise((res) => {
        resolve = res;
      });
    },
  };
  return { llm, prompts, respond: (text) => resolve?.(text) };
}

/** A model that is never called: the greetings are already prepared. */
function silentLlm(): { llm: LlmClient; calls(): number } {
  let count = 0;
  const llm: LlmClient = {
    // eslint-disable-next-line @typescript-eslint/require-await, require-yield
    async *streamChat() {
      return;
    },
    complete() {
      count += 1;
      return Promise.resolve('');
    },
  };
  return { llm, calls: () => count };
}

async function get(test: Awaited<ReturnType<typeof buildTestApp>>, url: string) {
  return test.app.inject({ method: 'GET', url, headers: test.authHeaders });
}

describe('GET /greetings', () => {
  it('asks for the access code, like every route', async () => {
    const { app } = await buildTestApp({ dbOptions: { now: () => NOW } });
    const response = await app.inject({ method: 'GET', url: `/greetings?date=${TODAY}` });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: { code: 'unauthorized', message: "Code d'accès incorrect." },
    });
  });

  it('refuses a date that is not a real AAAA-MM-JJ day', async () => {
    const test = await buildTestApp({ dbOptions: { now: () => NOW } });
    for (const date of ['garbage', '12/07/2026', '2026-13-01', '2026-02-30', '2026-12-7', '']) {
      const response = await get(test, `/greetings?date=${encodeURIComponent(date)}`);
      expect(response.statusCode).toBe(400);
      expect(apiErrorSchema.parse(response.json()).error.message).toBe(
        'La date doit être un jour au format AAAA-MM-JJ.',
      );
    }
  });

  it('refuses a date more than one day away from the server today', async () => {
    const test = await buildTestApp({ dbOptions: { now: () => NOW } });
    for (const date of [dayOffset(2), dayOffset(-2), '2020-01-01']) {
      const response = await get(test, `/greetings?date=${date}`);
      expect(response.statusCode).toBe(400);
      expect(apiErrorSchema.parse(response.json()).error.message).toBe(
        "La date ne doit pas être à plus d'un jour d'aujourd'hui.",
      );
    }
  });

  it('takes the day of today, yesterday and tomorrow', async () => {
    const test = await buildTestApp({ dbOptions: { now: () => NOW } });
    for (const date of [TODAY, dayOffset(-1), dayOffset(1)]) {
      const response = await get(test, `/greetings?date=${date}`);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ greetings: [] });
    }
  });

  it('serves the prepared greetings of the date at once, without the model', async () => {
    const stub = silentLlm();
    const test = await buildTestApp({ llm: stub.llm, dbOptions: { now: () => NOW } });
    test.db.greetings.saveBatch(TODAY, [
      { period: 'morning', title: 'Bonjour !', subtitle: 'Bien dormi ?' },
      { period: 'evening', title: 'Bonsoir !', subtitle: 'Bien fatigué ?' },
    ]);
    const response = await get(test, `/greetings?date=${TODAY}`);
    expect(response.statusCode).toBe(200);
    expect(greetingsResponseSchema.parse(response.json())).toEqual({
      greetings: [
        { period: 'morning', title: 'Bonjour !', subtitle: 'Bien dormi ?' },
        { period: 'evening', title: 'Bonsoir !', subtitle: 'Bien fatigué ?' },
      ],
    });
    expect(stub.calls()).toBe(0);
  });

  it('answers at once with an empty list, then with the batch once prepared', async () => {
    const stub = pendingLlm();
    const test = await buildTestApp({ llm: stub.llm, dbOptions: { now: () => NOW } });
    const first = await get(test, `/greetings?date=${TODAY}`);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ greetings: [] });
    expect(stub.prompts).toHaveLength(1);
    stub.respond(batchJson('Titre'));
    // La relecture, second appel de la tentative, ne reçoit que les phrases.
    await vi.waitFor(() => {
      expect(stub.prompts).toHaveLength(2);
    });
    expect(stub.prompts[1]).toBe(batchJson('Titre'));
    stub.respond(batchJson('Titre'));
    await vi.waitFor(() => {
      expect(test.db.greetings.listForDate(TODAY)).toHaveLength(
        GREETING_PERIODS.length * GREETINGS_PER_PERIOD,
      );
    });
    const second = await get(test, `/greetings?date=${TODAY}`);
    expect(second.statusCode).toBe(200);
    expect(greetingsResponseSchema.parse(second.json()).greetings).toHaveLength(15);
  });
});
