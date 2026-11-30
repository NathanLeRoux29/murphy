import {
  apiErrorSchema,
  DEFAULT_PERSONALITY,
  PERSONALITY_MAX_LENGTH,
  personalityResponseSchema,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

describe('personality routes', () => {
  it('returns the default personality when nothing is stored', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/personality', headers: authHeaders });
    expect(response.statusCode).toBe(200);
    expect(personalityResponseSchema.parse(response.json()).text).toBe(DEFAULT_PERSONALITY);
  });

  it('stores a personality (PUT) and returns it on the next GET', async () => {
    const { app, authHeaders } = await buildTestApp();
    const stored = await app.inject({
      method: 'PUT',
      url: '/personality',
      headers: authHeaders,
      payload: { text: 'Tu es direct et efficace.' },
    });
    expect(stored.statusCode).toBe(200);
    expect(personalityResponseSchema.parse(stored.json()).text).toBe('Tu es direct et efficace.');

    const read = await app.inject({ method: 'GET', url: '/personality', headers: authHeaders });
    expect(personalityResponseSchema.parse(read.json()).text).toBe('Tu es direct et efficace.');
  });

  it('trims the ends of the stored text', async () => {
    const { app, authHeaders } = await buildTestApp();
    const stored = await app.inject({
      method: 'PUT',
      url: '/personality',
      headers: authHeaders,
      payload: { text: '  Tu es direct.  ' },
    });
    expect(personalityResponseSchema.parse(stored.json()).text).toBe('Tu es direct.');
  });

  it('rejects a text longer than the limit with the French envelope', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'PUT',
      url: '/personality',
      headers: authHeaders,
      payload: { text: 'a'.repeat(PERSONALITY_MAX_LENGTH + 1) },
    });
    expect(response.statusCode).toBe(400);
    expectError(
      response.json(),
      'invalid_request',
      `La personnalité doit contenir entre 1 et ${String(PERSONALITY_MAX_LENGTH)} caractères.`,
    );
  });

  it('rejects an empty text and values that are not strings', async () => {
    const { app, authHeaders } = await buildTestApp();
    for (const text of ['', '   ', 42, null]) {
      const response = await app.inject({
        method: 'PUT',
        url: '/personality',
        headers: authHeaders,
        payload: { text },
      });
      expect(response.statusCode).toBe(400);
      expectError(
        response.json(),
        'invalid_request',
        `La personnalité doit contenir entre 1 et ${String(PERSONALITY_MAX_LENGTH)} caractères.`,
      );
    }
  });

  it('rejects a request without the access code', async () => {
    const { app } = await buildTestApp();
    for (const method of ['GET', 'PUT'] as const) {
      const response = await app.inject({ method, url: '/personality' });
      expect(response.statusCode).toBe(401);
      expectError(response.json(), 'unauthorized', "Code d'accès incorrect.");
    }
  });

  it('rejects an invalid JSON body with the French envelope', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'PUT',
      url: '/personality',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      payload: '{nope',
    });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', 'Requête invalide.');
  });
});
