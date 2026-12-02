import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakePageReader } from '../../test/fakePageReader.js';
import { fakeSearxng } from '../../test/fakeSearxng.js';
import { toolContext } from '../../test/toolContext.js';
import { createProductionTools } from './production.js';
import type { WeatherReport, WeatherService } from './weather.js';

const REPORT: WeatherReport = {
  place: 'Villefictive',
  temperatureC: 12.5,
  feelsLikeC: 10.1,
  humidityPercent: 80,
  windKmh: 15.2,
  weatherCode: 0,
};

const WEATHER: WeatherService = { fetchWeather: () => Promise.resolve(REPORT) };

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
    const names = createProductionTools({ weather: WEATHER })
      .all()
      .map((tool) => tool.name);
    expect(names).toEqual(['datetime', 'weather']);
  });

  it('gives the weather tool the injected service', async () => {
    const fetchWeather = vi.fn<WeatherService['fetchWeather']>(() => Promise.resolve(REPORT));
    const weather = createProductionTools({ weather: { fetchWeather } })
      .all()
      .find((tool) => tool.name === 'weather');
    const context = toolContext();
    expect(await weather?.execute({ city: 'Villefictive' }, context)).toEqual({
      ok: true,
      value: REPORT,
    });
    expect(fetchWeather).toHaveBeenCalledWith('Villefictive', context.signal);
  });

  it('adds the web search tool when it is given its services, and runs it on them', async () => {
    const searxng = fakeSearxng();
    const pages = fakePageReader();
    const tools = createProductionTools({
      weather: WEATHER,
      web: { search: searxng.service, reader: pages.reader },
    }).all();
    expect(tools.map((tool) => tool.name)).toEqual(['datetime', 'weather', 'web_search']);

    const webSearch = tools.find((tool) => tool.name === 'web_search');
    expect(await webSearch?.execute({ query: 'crêpes' }, toolContext())).toMatchObject({
      ok: true,
    });
    expect(searxng.queries).toEqual(['crêpes']);
    expect(pages.urls).toHaveLength(2);
  });
});
