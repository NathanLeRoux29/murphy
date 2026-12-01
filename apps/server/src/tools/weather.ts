import { object, string } from 'zod';

import type { ToolDefinition } from './registry.js';

/** The current weather of a place, as the model gets it: small, units in the names. */
export interface WeatherReport {
  /** The place the service resolved the city to, with its region and country when known. */
  place: string;
  region?: string;
  country?: string;
  temperatureC: number;
  feelsLikeC: number;
  humidityPercent: number;
  windKmh: number;
  /** WMO weather code; `conditions` spells it out when the code is known. */
  weatherCode: number;
  conditions?: string;
}

/** Where the weather comes from: injected, so that the tool's tests never touch the network. */
export interface WeatherService {
  /** `null` when the city is unknown; rejects when the service fails or the signal aborts. */
  fetchWeather(city: string, signal: AbortSignal): Promise<WeatherReport | null>;
}

/**
 * Every "other" character (control, format such as bidi overrides or zero-width, lone surrogate,
 * private use, unassigned), and the line and paragraph separators.
 */
const INVISIBLE = /[\p{C}\p{Zl}\p{Zp}]/u;

// One line of visible text: the city ends up in the bubble labels as is. A refinement, not a
// regex: a regex would reach the model's JSON Schema as a `pattern` some providers reject.
const parameters = object({
  city: string()
    .trim()
    .min(1)
    .max(100)
    .refine((city) => !INVISIBLE.test(city)),
});

function cityOf(args: unknown): string {
  return parameters.parse(args).city;
}

export function createWeatherTool(service: WeatherService): ToolDefinition {
  return {
    name: 'weather',
    description:
      'Get the current weather of a city: temperature, feels-like temperature, humidity, ' +
      'wind and conditions. Pass only the city name, without region, country or postal code: ' +
      'the search does not understand them.',
    parameters,
    kind: 'read',
    label: (args) => `regarde la météo à ${cityOf(args)}`,
    resultLabel: (args) => `a regardé la météo à ${cityOf(args)}`,
    async execute(args, { signal }) {
      let report: WeatherReport | null;
      try {
        report = await service.fetchWeather(cityOf(args), signal);
      } catch {
        // The failure's own message can hold a URL or a response: the model gets a fixed one.
        return { ok: false, error: 'Weather service unavailable.' };
      }
      if (report === null) return { ok: false, error: 'City not found.' };
      // A spread copy: an interface has no index signature, the SDK's JSON object type needs one.
      return { ok: true, value: { ...report } };
    },
  };
}
