import { createDateTimeTool } from './date.js';
import { createToolRegistry, type ToolRegistry } from './registry.js';
import { createWeatherTool, type WeatherService } from './weather.js';
import { createWebSearchTool, type WebSearchServices } from './webSearch.js';

/**
 * Murphy's tools. The services are given by the caller: Open-Meteo, SearXNG and the page reader in
 * production, fakes in the tests, which never reach the network. Without `web` (no SearXNG
 * configured), there is no web search at all.
 */
export function createProductionTools(
  weather: WeatherService,
  web?: WebSearchServices,
): ToolRegistry {
  return createToolRegistry([
    createDateTimeTool(),
    createWeatherTool(weather),
    ...(web === undefined ? [] : [createWebSearchTool(web)]),
  ]);
}
