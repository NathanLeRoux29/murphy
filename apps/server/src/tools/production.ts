import { createDateTimeTool } from './date.js';
import { createToolRegistry, type ToolRegistry } from './registry.js';
import { createWeatherTool, type WeatherService } from './weather.js';

/**
 * Murphy's tools. The weather service is given by the caller: Open-Meteo in production
 * (`createOpenMeteoService`), a fake in the tests, which never reach the network.
 */
export function createProductionTools(weather: WeatherService): ToolRegistry {
  return createToolRegistry([createDateTimeTool(), createWeatherTool(weather)]);
}
