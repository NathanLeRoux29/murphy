import type { WeatherReport, WeatherService } from '../src/tools/weather.js';

/** The weather of the fake service, made-up place included: never a real one (public repo). */
export const FAKE_WEATHER_REPORT: WeatherReport = Object.freeze({
  place: 'Villefictive',
  country: 'Paysfictif',
  temperatureC: 18,
  feelsLikeC: 17,
  humidityPercent: 60,
  windKmh: 10,
  weatherCode: 1,
  conditions: 'mainly clear',
});

export interface FakeWeather {
  service: WeatherService;
  /** The cities asked for, in order. */
  cities: string[];
}

/**
 * A weather service without network, for every server the tests and the end-to-end flows start:
 * Open-Meteo is never reached from them. Plain code, without vitest: the e2e server runs outside.
 */
export function fakeWeather(report: WeatherReport = FAKE_WEATHER_REPORT): FakeWeather {
  const cities: string[] = [];
  return {
    cities,
    service: {
      fetchWeather: (city) => {
        cities.push(city);
        return Promise.resolve({ ...report });
      },
    },
  };
}
