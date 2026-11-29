import { apiErrorSchema } from '@murphy/shared';
import { connect, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { buildTestApp } from '../test/helpers.js';

describe('buildApp wiring', () => {
  it('answers 429 on the 4th bad-code request with rateLimitMax 3', async () => {
    const { app } = await buildTestApp({ options: { rateLimitMax: 3 } });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const response = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { authorization: 'Bearer wrong-code-value' },
      });
      statuses.push(response.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it('answers 401 with the envelope on a wrong letter case', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { authorization: authHeaders.authorization.toUpperCase() },
    });
    expect(response.statusCode).toBe(401);
    expect(apiErrorSchema.parse(response.json()).error.code).toBe('unauthorized');
  });

  it('answers the 500 envelope when a route throws, without leaking the message', async () => {
    const { app, db, authHeaders } = await buildTestApp();
    db.conversations.list = () => {
      throw new Error('secret internal detail');
    };
    const response = await app.inject({
      method: 'GET',
      url: '/conversations',
      headers: authHeaders,
    });
    expect(response.statusCode).toBe(500);
    expect(apiErrorSchema.parse(response.json()).error.code).toBe('internal');
    expect(response.body).not.toContain('secret internal detail');
  });

  it('answers the 400 envelope on a malformed URL', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/%zz', headers: authHeaders });
    expect(response.statusCode).toBe(400);
    expect(apiErrorSchema.parse(response.json()).error.message).toBe('Requête invalide.');
  });

  it('answers « Requête invalide. » to garbage sent on a real socket', async () => {
    const { app } = await buildTestApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const raw = await new Promise<string>((resolve, reject) => {
      const client = connect(port, '127.0.0.1', () => {
        client.write('this is not http\r\n\r\n');
      });
      let data = '';
      client.on('data', (chunk) => (data += String(chunk)));
      client.on('close', () => {
        resolve(data);
      });
      client.on('error', reject);
    });
    expect(raw).toContain('400 Bad Request');
    expect(raw).toContain('"message":"Requête invalide."');
  });

  it.each([
    { name: 'rateLimitMax', value: 0 },
    { name: 'rateLimitMax', value: Number.NaN },
    { name: 'rateLimitMax', value: -1 },
    { name: 'rateLimitMax', value: 1.5 },
    { name: 'pingIntervalMs', value: 0 },
    { name: 'titleTimeoutMs', value: -5 },
  ])('rejects $name = $value', async ({ name, value }) => {
    await expect(buildTestApp({ options: { [name]: value } })).rejects.toThrow(name);
  });
});
