import { storedSourceUrls } from '../db/storedSources.js';
import { createDateTimeTool } from './date.js';
import { createReadPageTool } from './readPage.js';
import { createToolRegistry, type ToolRegistry } from './registry.js';
import { createWeatherTool, type WeatherService } from './weather.js';
import { createWebSearchTool, type WebSearchServices } from './webSearch.js';

/** The services Murphy's tools run on. Without `web`, there is no web search nor page read at all. */
export interface ToolServices {
  weather: WeatherService;
  web?: WebSearchServices | undefined;
}

/**
 * Murphy's tools. The services are given by the caller: Open-Meteo, SearXNG and the page reader in
 * production, fakes in the tests, which never reach the network.
 */
export function createProductionTools({ weather, web }: ToolServices): ToolRegistry {
  return createToolRegistry([
    createDateTimeTool(),
    createWeatherTool(weather),
    // Together or not at all: the rules of both come with web_search (`chatInstructions`).
    // read_page may also open again the sources stored with the conversation's replies.
    ...(web === undefined
      ? []
      : [createWebSearchTool(web), createReadPageTool({ ...web, storedSourceUrls })]),
  ]);
}
