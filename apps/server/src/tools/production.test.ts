import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakePageReader } from '../../test/fakePageReader.js';
import { fakeSearxng } from '../../test/fakeSearxng.js';
import type { Db } from '../db/client.js';
import { createProductionTools } from './production.js';
import { ReplySources } from './sources.js';
import type { WeatherReport, WeatherService } from './weather.js';

const CONTEXT = {
  db: {} as Db,
  signal: new AbortController().signal,
  sources: new ReplySources(),
};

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
  it('registers exactly the date and time tool and the weather tool, without web search', () => {
    const service: WeatherService = { fetchWeather: () => Promise.resolve(REPORT) };
    const names = createProductionTools(service)
      .all()
      .map((tool) => tool.name);
    expect(names).toEqual(['datetime', 'weather']);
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

  it('adds the web search tool when it is given its services, and runs it on them', async () => {
    const service: WeatherService = { fetchWeather: () => Promise.resolve(REPORT) };
    const searxng = fakeSearxng();
    const pages = fakePageReader();
    const tools = createProductionTools(service, {
      search: searxng.service,
      reader: pages.reader,
    }).all();
    expect(tools.map((tool) => tool.name)).toEqual(['datetime', 'weather', 'web_search']);

    const webSearch = tools.find((tool) => tool.name === 'web_search');
    expect(await webSearch?.execute({ query: 'crêpes' }, CONTEXT)).toMatchObject({ ok: true });
    expect(searxng.queries).toEqual(['crêpes']);
    expect(pages.urls).toHaveLength(2);
  });
});
