import { healthResponseSchema } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildTestApp, MODEL } from '../../test/helpers.js';

describe('GET /health', () => {
  it('returns the model name', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/health', headers: authHeaders });
    expect(response.statusCode).toBe(200);
    expect(healthResponseSchema.parse(response.json())).toEqual({ status: 'ok', model: MODEL });
    expect(response.json()).toEqual({ status: 'ok', model: MODEL });
  });

  it('refuses a request without the access code', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(401);
  });
});
