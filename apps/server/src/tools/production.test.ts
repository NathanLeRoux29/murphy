import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/client.js';
import { createProductionTools } from './production.js';
import type { WeatherReport, WeatherService } from './weather.js';

const CONTEXT = { db: {} as Db, signal: new AbortController().signal };

const REPORT: WeatherReport = {
  place: 'Villefictive',
  temperatureC: 12.5,
  feelsLikeC: 10.1,
  humidityPercent: 80,
  windKmh: 15.2,
  weatherCode: 0,
};

const fetchStub = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(fetchStub).not.toHaveBeenCalled();
  fetchStub.mockClear();
});

describe('createProductionTools', () => {
  it('registers exactly the date and time tool and the weather tool', () => {
    const service: WeatherService = { fetchWeather: () => Promise.resolve(REPORT) };
    const names = createProductionTools(service)
      .all()
      .map((tool) => tool.name);
    expect(names).toEqual(['datetime', 'weather']);
  });

  it('registers no write tool: the confirmation is only tested with a tool of the tests', () => {
    const service: WeatherService = { fetchWeather: () => Promise.resolve(REPORT) };
    const kinds = createProductionTools(service)
      .all()
      .map((tool) => tool.kind);
    expect(kinds).toEqual(['read', 'read']);
  });

  it('gives the weather tool the injected service', async () => {
    const fetchWeather = vi.fn<WeatherService['fetchWeather']>(() => Promise.resolve(REPORT));
    const weather = createProductionTools({ fetchWeather })
      .all()
      .find((tool) => tool.name === 'weather');
    expect(await weather?.execute({ city: 'Villefictive' }, CONTEXT)).toEqual({
      ok: true,
      value: REPORT,
    });
    expect(fetchWeather).toHaveBeenCalledWith('Villefictive', CONTEXT.signal);
  });
});
