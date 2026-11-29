import { describe, expect, it } from 'vitest';
import { buildLoggerOptions } from './logger.js';
import { buildTestApp, TEST_TOKEN } from '../test/helpers.js';

describe('buildLoggerOptions', () => {
  it('takes the level from the config', () => {
    expect(buildLoggerOptions({ logLevel: 'warn' }).level).toBe('warn');
  });

  it('logs only the method, the path without query string and the request id', async () => {
    const lines: string[] = [];
    const { app, authHeaders } = await buildTestApp({
      logLevel: 'info',
      loggerStream: { write: (line: string) => lines.push(line) },
    });
    await app.inject({ method: 'GET', url: '/health?secret=hunter2', headers: authHeaders });
    await app.inject({
      method: 'GET',
      url: '/health',
      headers: { authorization: 'Bearer wrong-code-value' },
    });

    const output = lines.join('');
    expect(output).toContain('"path":"/health"');
    expect(output).not.toContain('hunter2');
    expect(output).not.toContain('secret=');
    expect(output).not.toContain(TEST_TOKEN);
    expect(output).not.toContain('wrong-code-value');
    const request = lines
      .map((line) => JSON.parse(line) as { req?: Record<string, unknown> })
      .find((entry) => entry.req !== undefined)?.req;
    expect(Object.keys(request ?? {}).sort()).toEqual(['id', 'method', 'path']);
    expect(request).toMatchObject({ method: 'GET', path: '/health' });
  });
});
