import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { manualTimers } from '../../test/timers.js';
import { loadConfig } from '../config.js';
import { createOpenMeteoService, MAX_RESPONSE_BYTES, WEATHER_TIMEOUT_MS } from './openMeteo.js';

/**
 * An answer of the fake service: a JSON body, a raw body, a body in chunks without a declared
 * length, a declared length whose body never ends, a redirect, another answer once a promise
 * settles, or nothing at all.
 */
type Answer =
  | { status?: number; json: unknown }
  | { status?: number; raw: string }
  | { chunks: string[]; endless?: true }
  | { declaredLength: number; start: string }
  | { redirect: string }
  | { after: Promise<void>; then: Answer }
  | 'hang';

interface FakeWeather {
  url: string;
  answers: { geocoding: Answer; forecast: Answer };
  /** Every request, in order: its URL, and whether the client gave up on it. */
  requests: { url: URL; closed: boolean }[];
  close(): Promise<void>;
}

/** The two Open-Meteo APIs on one local server: geocoding under /geo, forecast under /meteo. */
async function startFakeWeather(): Promise<FakeWeather> {
  const fake: FakeWeather = {
    url: '',
    answers: { geocoding: { json: { results: [PLACE] } }, forecast: { json: FORECAST } },
    requests: [],
    close: () => Promise.resolve(),
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const request = { url, closed: false };
    fake.requests.push(request);
    res.on('close', () => {
      request.closed = !res.writableFinished;
    });
    respond(
      res,
      url.pathname === '/geo/search'
        ? fake.answers.geocoding
        : url.pathname === '/meteo/forecast'
          ? fake.answers.forecast
          : { status: 404, raw: 'not found' },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  fake.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
  return fake;
}

function respond(res: ServerResponse, answer: Answer): void {
  if (answer === 'hang') return;
  if ('after' in answer) {
    void answer.after.then(() => {
      respond(res, answer.then);
    });
    return;
  }
  if ('redirect' in answer) {
    res.writeHead(302, { location: answer.redirect }).end();
  } else if ('chunks' in answer) {
    // Written before the head is sent: no content-length, the body goes chunked.
    res.writeHead(200, { 'content-type': 'application/json' });
    for (const chunk of answer.chunks) res.write(chunk);
    if (answer.endless !== true) res.end();
  } else if ('declaredLength' in answer) {
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': String(answer.declaredLength),
    });
    res.write(answer.start);
  } else if ('json' in answer) {
    res
      .writeHead(answer.status ?? 200, { 'content-type': 'application/json' })
      .end(JSON.stringify(answer.json));
  } else {
    res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' }).end(answer.raw);
  }
}

const PLACE = {
  name: 'Villefictive',
  latitude: 12.5,
  longitude: -3.25,
  country: 'Paysfictif',
  admin1: 'Régionfictive',
};

const FORECAST = {
  latitude: 12.5,
  longitude: -3.25,
  current_units: { temperature_2m: '°C', wind_speed_10m: 'km/h' },
  current: {
    time: '2026-03-04T05:00',
    interval: 900,
    temperature_2m: 12.5,
    apparent_temperature: 10.1,
    relative_humidity_2m: 80,
    weather_code: 61,
    wind_speed_10m: 15.2,
  },
};

const SIGNAL = new AbortController().signal;

let fake: FakeWeather;

beforeEach(async () => {
  fake = await startFakeWeather();
});

afterEach(async () => {
  await fake.close();
});

function service(options?: Parameters<typeof createOpenMeteoService>[1]) {
  return createOpenMeteoService(
    { geocodingUrl: `${fake.url}/geo`, forecastUrl: `${fake.url}/meteo` },
    options,
  );
}

describe('createOpenMeteoService', () => {
  it('finds the city, then reads its current weather', async () => {
    expect(await service().fetchWeather('Villefictive', SIGNAL)).toEqual({
      place: 'Villefictive',
      region: 'Régionfictive',
      country: 'Paysfictif',
      temperatureC: 12.5,
      feelsLikeC: 10.1,
      humidityPercent: 80,
      windKmh: 15.2,
      weatherCode: 61,
      conditions: 'slight rain',
    });
    const [geocoding, forecast] = fake.requests;
    expect(fake.requests).toHaveLength(2);
    expect(geocoding?.url.pathname).toBe('/geo/search');
    expect(Object.fromEntries(geocoding?.url.searchParams ?? [])).toEqual({
      name: 'Villefictive',
      count: '1',
      language: 'fr',
      format: 'json',
    });
    expect(forecast?.url.pathname).toBe('/meteo/forecast');
    expect(Object.fromEntries(forecast?.url.searchParams ?? [])).toEqual({
      latitude: '12.5',
      longitude: '-3.25',
      current:
        'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m',
    });
  });

  it('sends the city as a single encoded parameter', async () => {
    await service().fetchWeather('Ville & fictive?x=1#é', SIGNAL);
    const geocoding = fake.requests[0]?.url.searchParams;
    expect(geocoding?.getAll('name')).toEqual(['Ville & fictive?x=1#é']);
    expect(geocoding?.has('x')).toBe(false);
  });

  it('leaves out the region, the country and the conditions it does not know', async () => {
    fake.answers.geocoding = {
      json: { results: [{ name: 'Villefictive', latitude: 0, longitude: 0 }] },
    };
    fake.answers.forecast = {
      json: { current: { ...FORECAST.current, weather_code: 42 } },
    };
    expect(await service().fetchWeather('Villefictive', SIGNAL)).toEqual({
      place: 'Villefictive',
      temperatureC: 12.5,
      feelsLikeC: 10.1,
      humidityPercent: 80,
      windKmh: 15.2,
      weatherCode: 42,
    });
  });

  it.each([
    ['without results', {}],
    ['with no result', { results: [] }],
  ])('answers null for an unknown city (%s), without asking the forecast', async (_case, json) => {
    fake.answers.geocoding = { json };
    expect(await service().fetchWeather('Villeinconnue', SIGNAL)).toBeNull();
    expect(fake.requests).toHaveLength(1);
  });

  it.each([
    // HTTP errors carry bodies the schemas accept: the status alone must make them fail.
    ['a geocoding HTTP 404 with an empty body', 'geocoding', { status: 404, json: {} }],
    ['a geocoding HTTP 500', 'geocoding', { status: 500, json: { results: [PLACE] } }],
    ['a forecast HTTP 503', 'forecast', { status: 503, json: FORECAST }],
    ['a geocoding body that is not JSON', 'geocoding', { raw: '<html>' }],
    ['a geocoding answer without body', 'geocoding', { status: 204, raw: '' }],
    ['a forecast body that is not JSON', 'forecast', { raw: '{"current":' }],
    ['a place without coordinates', 'geocoding', { json: { results: [{ name: 'Villefictive' }] } }],
    ['a latitude above 90', 'geocoding', { json: { results: [{ ...PLACE, latitude: 91 }] } }],
    ['a latitude below -90', 'geocoding', { json: { results: [{ ...PLACE, latitude: -91 }] } }],
    ['a longitude above 180', 'geocoding', { json: { results: [{ ...PLACE, longitude: 181 }] } }],
    ['a longitude below -180', 'geocoding', { json: { results: [{ ...PLACE, longitude: -181 }] } }],
    [
      'a name of 201 characters',
      'geocoding',
      { json: { results: [{ ...PLACE, name: 'V'.repeat(201) }] } },
    ],
    [
      'a country of 201 characters',
      'geocoding',
      { json: { results: [{ ...PLACE, country: 'P'.repeat(201) }] } },
    ],
    [
      'a region of 201 characters',
      'geocoding',
      { json: { results: [{ ...PLACE, admin1: 'R'.repeat(201) }] } },
    ],
    ['an empty name', 'geocoding', { json: { results: [{ ...PLACE, name: '' }] } }],
    [
      'a weather code that is not an integer',
      'forecast',
      { json: { current: { ...FORECAST.current, weather_code: 61.5 } } },
    ],
    ['a forecast without current weather', 'forecast', { json: { latitude: 0 } }],
    [
      'a temperature that is not a number',
      'forecast',
      { json: { current: { ...FORECAST.current, temperature_2m: 'chaud' } } },
    ],
  ] as const)('rejects %s', async (_case, api, answer) => {
    fake.answers[api] = answer;
    await expect(service().fetchWeather('Villefictive', SIGNAL)).rejects.toThrow();
  });

  it('accepts the bounds of the coordinates and of the names', async () => {
    fake.answers.geocoding = {
      json: {
        results: [
          { name: 'V'.repeat(200), latitude: -90, longitude: 180, country: 'P'.repeat(200) },
        ],
      },
    };
    expect(await service().fetchWeather('Villefictive', SIGNAL)).toMatchObject({
      place: 'V'.repeat(200),
      country: 'P'.repeat(200),
    });
    fake.answers.geocoding = {
      json: { results: [{ ...PLACE, latitude: 90, longitude: -180, admin1: 'R'.repeat(200) }] },
    };
    expect(await service().fetchWeather('Villefictive', SIGNAL)).toMatchObject({
      region: 'R'.repeat(200),
    });
    expect(fake.requests[3]?.url.searchParams.get('latitude')).toBe('90');
    expect(fake.requests[3]?.url.searchParams.get('longitude')).toBe('-180');
  });

  /** A valid geocoding body of exactly `bytes` bytes, padded with spaces before the end. */
  function geocodingOfSize(bytes: number): string {
    const json = JSON.stringify({ results: [PLACE] });
    return `${json.slice(0, -1)}${' '.repeat(bytes - Buffer.byteLength(json))}}`;
  }

  it('reads a response of exactly the size limit', async () => {
    const body = geocodingOfSize(MAX_RESPONSE_BYTES);
    expect(Buffer.byteLength(body)).toBe(MAX_RESPONSE_BYTES);
    fake.answers.geocoding = { chunks: [body.slice(0, 1000), body.slice(1000)] };
    expect(await service().fetchWeather('Villefictive', SIGNAL)).toMatchObject({
      place: 'Villefictive',
    });
  });

  it('rejects a response that grows past the size limit, without a declared length', async () => {
    const body = geocodingOfSize(MAX_RESPONSE_BYTES + 1);
    // The body never ends: only the client giving up closes the request.
    fake.answers.geocoding = { chunks: [body.slice(0, 1000), body.slice(1000)], endless: true };
    await expect(service().fetchWeather('Villefictive', SIGNAL)).rejects.toThrow();
    expect(fake.requests).toHaveLength(1);
    await vi.waitFor(() => {
      expect(fake.requests[0]?.closed).toBe(true);
    });
  });

  it('rejects at once a response declared larger than the limit, without reading it', async () => {
    fake.answers.geocoding = { declaredLength: MAX_RESPONSE_BYTES + 1, start: '{' };
    await expect(service().fetchWeather('Villefictive', SIGNAL)).rejects.toThrow();
    await vi.waitFor(() => {
      expect(fake.requests[0]?.closed).toBe(true);
    });
  });

  it('never follows a redirect', async () => {
    fake.answers.geocoding = { redirect: `${fake.url}/meteo/forecast` };
    await expect(service().fetchWeather('Villefictive', SIGNAL)).rejects.toThrow();
    expect(fake.requests).toHaveLength(1);
  });

  it("cancels the request when the reply's signal aborts", async () => {
    fake.answers.forecast = 'hang';
    const controller = new AbortController();
    const pending = service().fetchWeather('Villefictive', controller.signal);
    await vi.waitFor(() => {
      expect(fake.requests).toHaveLength(2);
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => {
      expect(fake.requests[1]?.closed).toBe(true);
    });
  });

  it('gives up after its timeout, which covers both requests', async () => {
    fake.answers.forecast = 'hang';
    const timers = manualTimers();
    const pending = service({ timers }).fetchWeather('Villefictive', SIGNAL);
    await vi.waitFor(() => {
      expect(fake.requests).toHaveLength(2);
    });
    timers.advance(WEATHER_TIMEOUT_MS - 1);
    expect(fake.requests[1]?.closed).toBe(false);
    timers.advance(1);
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => {
      expect(fake.requests[1]?.closed).toBe(true);
    });
  });

  it('gives up well before a reply is abandoned as silent, with the default settings', () => {
    // No chunk comes while a tool runs: the reply's idle timer must not fire before the weather.
    const { idleTimeoutMs } = loadConfig({
      LLM_BASE_URL: 'https://exemple.test/v1',
      LLM_API_KEY: 'cle-factice',
      LLM_MODEL: 'modele-factice',
      ACCESS_TOKEN: 'a'.repeat(16),
    }).llm;
    expect(WEATHER_TIMEOUT_MS * 2).toBeLessThanOrEqual(idleTimeoutMs);
  });

  it('keeps one budget for both requests, not a fresh one per request', async () => {
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.answers.geocoding = { after: released, then: { json: { results: [PLACE] } } };
    fake.answers.forecast = 'hang';
    const timers = manualTimers();
    const pending = service({ timers }).fetchWeather('Villefictive', SIGNAL);
    await vi.waitFor(() => {
      expect(fake.requests).toHaveLength(1);
    });
    // The geocoding takes nearly the whole budget, the forecast gets what is left: 1 ms.
    timers.advance(WEATHER_TIMEOUT_MS - 1);
    release();
    await vi.waitFor(() => {
      expect(fake.requests).toHaveLength(2);
    });
    timers.advance(1);
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => {
      expect(fake.requests[1]?.closed).toBe(true);
    });
  });

  it('clears its timer, whatever the outcome', async () => {
    const timers = manualTimers();
    await service({ timers }).fetchWeather('Villefictive', SIGNAL);
    expect(timers.pending()).toBe(0);
    fake.answers.geocoding = { status: 500, json: {} };
    await expect(service({ timers }).fetchWeather('Villefictive', SIGNAL)).rejects.toThrow();
    expect(timers.pending()).toBe(0);
  });
});
