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

  it('writes no request line at the info level, unlike the other routes', async () => {
    const lines: string[] = [];
    const { app, authHeaders } = await buildTestApp({
      logLevel: 'info',
      loggerStream: { write: (line: string) => lines.push(line) },
    });
    const messages = (): unknown[] =>
      lines.splice(0).map((line) => (JSON.parse(line) as { msg?: unknown }).msg);

    const health = await app.inject({ method: 'GET', url: '/health', headers: authHeaders });
    expect(health.statusCode).toBe(200);
    const healthMessages = messages();
    expect(healthMessages).not.toContain('incoming request');
    expect(healthMessages).not.toContain('request completed');

    await app.inject({ method: 'GET', url: '/conversations', headers: authHeaders });
    expect(messages()).toEqual(expect.arrayContaining(['incoming request', 'request completed']));
  });
});
