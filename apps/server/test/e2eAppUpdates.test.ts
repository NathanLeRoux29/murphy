import { createHash } from 'node:crypto';
import { appReleaseSchema } from '@murphy/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { E2E_APK, E2E_APP_UPDATE_ROUTE } from './e2eAppUpdates.js';
import { E2E_ACCESS_TOKEN, startE2eServer, type E2eServer } from './e2eServer.js';

let server: E2eServer | undefined;

afterEach(async () => {
  await server?.stop();
  server = undefined;
});

async function start(): Promise<string> {
  server = await startE2eServer({ port: 0, loggerStream: { write: () => undefined } });
  return `http://127.0.0.1:${String(server.port)}`;
}

function call(url: string, init: { method?: string; body?: unknown } = {}) {
  return fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${E2E_ACCESS_TOKEN}`,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

describe('the versions of the app on the end-to-end server (#508)', () => {
  it('starts without a version: the app is up to date', async () => {
    const url = await start();
    expect((await call(`${url}/app/latest`)).status).toBe(404);
  });

  it('the test route announces a version, whose fake APK the server serves', async () => {
    const url = await start();
    const announced = await call(`${url}${E2E_APP_UPDATE_ROUTE}`, {
      method: 'POST',
      body: { versionCode: 99_999 },
    });
    expect(announced.status).toBe(200);
    const latest = appReleaseSchema.parse(await (await call(`${url}/app/latest`)).json());
    expect(latest).toEqual({
      version: '0.1.99999',
      versionCode: 99_999,
      size: E2E_APK.length,
      sha256: createHash('sha256').update(E2E_APK).digest('hex'),
    });
    const apk = await call(`${url}/app/apk/99999`);
    expect(apk.status).toBe(200);
    expect(Buffer.from(await apk.arrayBuffer()).equals(E2E_APK)).toBe(true);
  });

  it('the test route takes the version back, for a flow played again', async () => {
    const url = await start();
    await call(`${url}${E2E_APP_UPDATE_ROUTE}`, { method: 'POST', body: { versionCode: 7 } });
    expect((await call(`${url}${E2E_APP_UPDATE_ROUTE}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`${url}/app/latest`)).status).toBe(404);
    expect((await call(`${url}/app/apk/7`)).status).toBe(404);
    // Twice in a row: nothing left to take back is no error.
    expect((await call(`${url}${E2E_APP_UPDATE_ROUTE}`, { method: 'DELETE' })).status).toBe(200);
  });

  it('the test route needs the access code and a valid versionCode', async () => {
    const url = await start();
    for (const method of ['POST', 'DELETE']) {
      expect((await fetch(`${url}${E2E_APP_UPDATE_ROUTE}`, { method })).status).toBe(401);
    }
    for (const body of [{}, { versionCode: 0 }, { versionCode: 1.5 }, { versionCode: '7' }]) {
      const refused = await call(`${url}${E2E_APP_UPDATE_ROUTE}`, { method: 'POST', body });
      expect(refused.status).toBe(400);
    }
    expect((await call(`${url}/app/latest`)).status).toBe(404);
  });
});
