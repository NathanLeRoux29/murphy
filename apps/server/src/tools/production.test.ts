import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakePageReader } from '../../test/fakePageReader.js';
import { FAKE_SEARCH_RESULTS, fakeSearxng } from '../../test/fakeSearxng.js';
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
  it('registers exactly the date and time tool and the weather tool, without web tools', () => {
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

  it('adds the web tools when they are given their services, and runs them on them', async () => {
    const third = { title: 'Forum fictif', url: 'https://forum.exemple.test/', snippet: 'Avis.' };
    const searxng = fakeSearxng([...FAKE_SEARCH_RESULTS, third]);
    const pages = fakePageReader();
    const tools = createProductionTools({
      weather: WEATHER,
      web: { search: searxng.service, reader: pages.reader },
    }).all();
    expect(tools.map((tool) => tool.name)).toEqual([
      'datetime',
      'weather',
      'web_search',
      'read_page',
    ]);

    const context = toolContext();
    const webSearch = tools.find((tool) => tool.name === 'web_search');
    expect(await webSearch?.execute({ query: 'crêpes' }, context)).toMatchObject({
      ok: true,
    });
    expect(searxng.queries).toEqual(['crêpes']);
    expect(pages.urls).toHaveLength(2);

    // The third result: web_search gave it, without reading it.
    const readPage = tools.find((tool) => tool.name === 'read_page');
    expect(await readPage?.execute({ url: third.url }, context)).toMatchObject({
      ok: true,
      value: { number: 3 },
    });
    expect(pages.urls).toHaveLength(3);
  });
});
