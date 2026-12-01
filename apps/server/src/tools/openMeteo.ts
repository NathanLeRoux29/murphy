import { array, int, number, object, string, type ZodType } from 'zod';

import type { Config } from '../config.js';
import { systemTimers, type Timers } from '../timers.js';
import type { WeatherReport, WeatherService } from './weather.js';

/** How long a lookup may take, both requests together. */
export const WEATHER_TIMEOUT_MS = 10_000;

/** The largest response read from the service: its answers fit in a few hundred bytes. */
export const MAX_RESPONSE_BYTES = 64 * 1024;

const CURRENT_FIELDS = [
  'temperature_2m',
  'apparent_temperature',
  'relative_humidity_2m',
  'weather_code',
  'wind_speed_10m',
].join(',');

const name = string().min(1).max(200);

const geocodingSchema = object({
  results: array(
    object({
      name,
      latitude: number().min(-90).max(90),
      longitude: number().min(-180).max(180),
      country: name.optional(),
      admin1: name.optional(),
    }),
  ).optional(),
});

const forecastSchema = object({
  current: object({
    temperature_2m: number(),
    apparent_temperature: number(),
    relative_humidity_2m: number(),
    weather_code: int(),
    wind_speed_10m: number(),
  }),
});

/** WMO weather codes, as Open-Meteo documents them, in words the model reads. */
const CONDITIONS: Readonly<Record<number, string>> = {
  0: 'clear sky',
  1: 'mainly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'fog',
  48: 'depositing rime fog',
  51: 'light drizzle',
  53: 'moderate drizzle',
  55: 'dense drizzle',
  56: 'light freezing drizzle',
  57: 'dense freezing drizzle',
  61: 'slight rain',
  63: 'moderate rain',
  65: 'heavy rain',
  66: 'light freezing rain',
  67: 'heavy freezing rain',
  71: 'slight snowfall',
  73: 'moderate snowfall',
  75: 'heavy snowfall',
  77: 'snow grains',
  80: 'slight rain showers',
  81: 'moderate rain showers',
  82: 'violent rain showers',
  85: 'slight snow showers',
  86: 'heavy snow showers',
  95: 'thunderstorm',
  96: 'thunderstorm with slight hail',
  99: 'thunderstorm with heavy hail',
};

/**
 * GETs JSON and validates it. A redirect is never followed: the city goes to the configured
 * address only. Any failure (network, abort, HTTP status, body) rejects.
 */
async function getJson<T>(url: URL, schema: ZodType<T>, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    redirect: 'error',
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Weather service answered ${String(response.status)}`);
  }
  return schema.parse(await readJson(response));
}

/** The body as JSON, refused past `MAX_RESPONSE_BYTES`: declared or not, it is never all read. */
async function readJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new Error('Weather response too large');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body !== null) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('Weather response too large');
      }
      chunks.push(value);
    }
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function withQuery(base: string, path: string, query: Record<string, string>): URL {
  const url = new URL(`${base}${path}`);
  url.search = new URLSearchParams(query).toString();
  return url;
}

/** The public Open-Meteo service, without key or account: geocoding, then current weather. */
export function createOpenMeteoService(
  urls: Config['weather'],
  options: { timers?: Timers } = {},
): WeatherService {
  const timers = options.timers ?? systemTimers;
  return {
    async fetchWeather(city, signal) {
      const timeout = new AbortController();
      const timer = timers.setTimeout(() => {
        timeout.abort();
      }, WEATHER_TIMEOUT_MS);
      const both = AbortSignal.any([signal, timeout.signal]);
      try {
        const search = withQuery(urls.geocodingUrl, '/search', {
          name: city,
          count: '1',
          language: 'fr',
          format: 'json',
        });
        const place = (await getJson(search, geocodingSchema, both)).results?.[0];
        if (place === undefined) return null;

        const forecast = withQuery(urls.forecastUrl, '/forecast', {
          latitude: String(place.latitude),
          longitude: String(place.longitude),
          current: CURRENT_FIELDS,
        });
        const { current } = await getJson(forecast, forecastSchema, both);

        const report: WeatherReport = {
          place: place.name,
          temperatureC: current.temperature_2m,
          feelsLikeC: current.apparent_temperature,
          humidityPercent: current.relative_humidity_2m,
          windKmh: current.wind_speed_10m,
          weatherCode: current.weather_code,
        };
        if (place.admin1 !== undefined) report.region = place.admin1;
        if (place.country !== undefined) report.country = place.country;
        const conditions = CONDITIONS[current.weather_code];
        if (conditions !== undefined) report.conditions = conditions;
        return report;
      } finally {
        timers.clearTimeout(timer);
      }
    },
  };
}
