import { apiErrorSchema, briefingSettingsSchema, DEFAULT_BRIEFING_SETTINGS } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';
import { BRIEFING_KEY } from '../db/settings.js';

const INVALID_SETTINGS_MESSAGE =
  'Les réglages du briefing doivent indiquer s’il est activé et une heure au format HH:MM.';

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

describe('briefing settings routes', () => {
  it('returns the default settings when nothing is stored', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'GET',
      url: '/briefing/settings',
      headers: authHeaders,
    });
    expect(response.statusCode).toBe(200);
    expect(briefingSettingsSchema.parse(response.json())).toEqual(DEFAULT_BRIEFING_SETTINGS);
  });

  it('stores the settings (PUT) and returns them on the next GET', async () => {
    const { app, authHeaders } = await buildTestApp();
    const stored = await app.inject({
      method: 'PUT',
      url: '/briefing/settings',
      headers: authHeaders,
      payload: { enabled: false, time: '06:45' },
    });
    expect(stored.statusCode).toBe(200);
    expect(stored.json()).toEqual({ enabled: false, time: '06:45' });

    const read = await app.inject({
      method: 'GET',
      url: '/briefing/settings',
      headers: authHeaders,
    });
    expect(read.json()).toEqual({ enabled: false, time: '06:45' });
  });

  it('keeps only the known keys of the body', async () => {
    const { app, authHeaders, db } = await buildTestApp();
    const stored = await app.inject({
      method: 'PUT',
      url: '/briefing/settings',
      headers: authHeaders,
      payload: { enabled: true, time: '08:00', city: 'Brest' },
    });
    expect(stored.json()).toEqual({ enabled: true, time: '08:00' });
    expect(JSON.parse(db.settings.get(BRIEFING_KEY) ?? 'null')).toEqual({
      enabled: true,
      time: '08:00',
    });
  });

  it('returns the default settings when the stored value cannot be read', async () => {
    const { app, authHeaders, db } = await buildTestApp();
    for (const value of ['{nope', '"07:30"', '{"enabled":true,"time":"7h30"}', 'null']) {
      db.settings.put(BRIEFING_KEY, value);
      const response = await app.inject({
        method: 'GET',
        url: '/briefing/settings',
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(DEFAULT_BRIEFING_SETTINGS);
    }
  });

  it('rejects invalid settings with the French envelope, and stores nothing', async () => {
    const { app, authHeaders, db } = await buildTestApp();
    for (const payload of [
      { enabled: true, time: '24:00' },
      { enabled: true, time: '7:30' },
      { enabled: 'oui', time: '07:30' },
      { time: '07:30' },
      { enabled: true },
      [],
    ]) {
      const response = await app.inject({
        method: 'PUT',
        url: '/briefing/settings',
        headers: authHeaders,
        payload,
      });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', INVALID_SETTINGS_MESSAGE);
    }
    expect(db.settings.get(BRIEFING_KEY)).toBeUndefined();
  });

  it('rejects a request without the access code', async () => {
    const { app } = await buildTestApp();
    for (const method of ['GET', 'PUT'] as const) {
      const response = await app.inject({ method, url: '/briefing/settings' });
      expect(response.statusCode).toBe(401);
      expectError(response.json(), 'unauthorized', "Code d'accès incorrect.");
    }
  });

  it('rejects an invalid JSON body with the French envelope', async () => {
    const { app, authHeaders } = await buildTestApp();
    const response = await app.inject({
      method: 'PUT',
      url: '/briefing/settings',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      payload: '{nope',
    });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', 'Requête invalide.');
  });
});
