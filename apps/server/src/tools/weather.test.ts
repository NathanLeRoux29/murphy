import { streamEventSchema } from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/client.js';
import { ReplySources } from './sources.js';
import { createToolRegistry, toSdkTools } from './registry.js';
import { createWeatherTool, type WeatherReport, type WeatherService } from './weather.js';

const CONTEXT = {
  db: {} as Db,
  signal: new AbortController().signal,
  sources: new ReplySources(),
};
/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

/** No network in the tools' tests: any fetch would hit this stub, and the test would fail. */
const fetchStub = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(fetchStub).not.toHaveBeenCalled();
  fetchStub.mockClear();
});

const REPORT: WeatherReport = {
  place: 'Villefictive',
  region: 'Régionfictive',
  country: 'Paysfictif',
  temperatureC: 12.5,
  feelsLikeC: 10.1,
  humidityPercent: 80,
  windKmh: 15.2,
  weatherCode: 61,
  conditions: 'slight rain',
};

/** A weather service that never touches the network: the tool's tests run on it only. */
function fakeService(answer: WeatherService['fetchWeather']) {
  const fetchWeather = vi.fn(answer);
  return { fetchWeather, service: { fetchWeather } satisfies WeatherService };
}

function runTool(service: WeatherService, args: unknown): Promise<unknown> {
  const tools = toSdkTools([createWeatherTool(service)], CONTEXT);
  return tools['weather']?.execute?.(args, NO_OPTIONS) as Promise<unknown>;
}

describe('createWeatherTool', () => {
  it('is a read tool the registry accepts', () => {
    const tool = createWeatherTool(fakeService(() => Promise.resolve(REPORT)).service);
    expect(tool.name).toBe('weather');
    expect(tool.kind).toBe('read');
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('tells the model to give the city name alone', () => {
    const { description } = createWeatherTool(fakeService(() => Promise.resolve(REPORT)).service);
    expect(description).toContain('Pass only the city name');
    expect(description).toContain('without region, country or postal code');
  });

  it('labels the bubble in French with the city', () => {
    const tool = createWeatherTool(fakeService(() => Promise.resolve(REPORT)).service);
    expect(tool.label({ city: 'Villefictive' })).toBe('regarde la météo à Villefictive');
    expect(tool.resultLabel({ city: 'Villefictive' })).toBe('a regardé la météo à Villefictive');
  });

  it('keeps the labels of the longest city within the bounds of a stream event', () => {
    const tool = createWeatherTool(fakeService(() => Promise.resolve(REPORT)).service);
    const city = 'V'.repeat(100);
    for (const label of [tool.label({ city }), tool.resultLabel({ city })]) {
      const event = { type: 'tool-start', toolCallId: crypto.randomUUID(), label };
      expect(streamEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it('gives the report of the service, asked with the trimmed city and the reply signal', async () => {
    const { service, fetchWeather } = fakeService(() => Promise.resolve(REPORT));
    expect(await runTool(service, { city: '  Villefictive ' })).toEqual({
      ok: true,
      value: REPORT,
    });
    expect(fetchWeather).toHaveBeenCalledWith('Villefictive', CONTEXT.signal);
  });

  it.each([
    ['an empty city', ''],
    ['a blank city', '   '],
    ['a city longer than 100 characters', 'V'.repeat(101)],
    ['a city with a line break', 'Ville\nfictive'],
    ['a city with a line separator (U+2028)', 'Ville\u2028fictive'],
    ['a city with a paragraph separator (U+2029)', 'Ville\u2029fictive'],
    ['a city with a bidi override (U+202E)', 'Ville\u202Efictive'],
    ['a city with a zero-width space (U+200B)', 'Ville\u200Bfictive'],
    ['a city with a lone surrogate', 'Ville\uD800fictive'],
    ['a city with a private-use character', 'Ville\uE000fictive'],
  ])('refuses %s without asking the service', async (_case, city) => {
    const { service, fetchWeather } = fakeService(() => Promise.resolve(REPORT));
    expect(await runTool(service, { city })).toEqual({
      ok: false,
      error: 'Invalid arguments: city',
    });
    expect(fetchWeather).not.toHaveBeenCalled();
  });

  it('gives the model a JSON Schema without pattern, which some providers reject', async () => {
    const { service } = fakeService(() => Promise.resolve(REPORT));
    const tools = toSdkTools([createWeatherTool(service)], CONTEXT);
    const inputSchema = tools['weather']?.inputSchema;
    if (inputSchema === undefined) throw new Error('the weather tool should have a schema');
    const jsonSchema = await asSchema(inputSchema).jsonSchema;
    expect(jsonSchema).toMatchObject({
      properties: { city: { type: 'string', minLength: 1, maxLength: 100 } },
    });
    expect(JSON.stringify(jsonSchema)).not.toContain('pattern');
  });

  it('parses its own output to the same value, as the agent loop parses it again', () => {
    const { parameters } = createWeatherTool(fakeService(() => Promise.resolve(REPORT)).service);
    const once: unknown = parameters.parse({ city: '  Villefictive ' });
    expect(once).toEqual({ city: 'Villefictive' });
    expect(parameters.parse(once)).toEqual(once);
  });

  it('accepts a city of exactly 100 characters', async () => {
    const { service } = fakeService(() => Promise.resolve(REPORT));
    expect(await runTool(service, { city: 'V'.repeat(100) })).toMatchObject({ ok: true });
  });

  it('reports an unknown city as a tool error', async () => {
    const { service } = fakeService(() => Promise.resolve(null));
    expect(await runTool(service, { city: 'Villeinconnue' })).toEqual({
      ok: false,
      error: 'City not found.',
    });
  });

  it("reports a failing service as a tool error, without the failure's own message", async () => {
    const { service } = fakeService(() => Promise.reject(new Error('détail-interne-secret')));
    const result = await runTool(service, { city: 'Villefictive' });
    expect(result).toEqual({ ok: false, error: 'Weather service unavailable.' });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
});
