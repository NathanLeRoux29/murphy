import fs from 'node:fs';
import path from 'node:path';
import type { MockContextConfig } from 'expo-router/testing-library';
import type { ComponentType } from 'react';

const APP_DIR = path.resolve(__dirname, '../src/app');
const ROUTE_FILE = /\.[tj]sx?$/;

function routeFiles(directory = ''): string[] {
  return fs.readdirSync(path.join(APP_DIR, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return routeFiles(relative);
    return ROUTE_FILE.test(entry.name) ? [relative] : [];
  });
}

/**
 * The routes of `src/app` plus test routes, to pass to `renderRouter`.
 *
 * Expo Router's `renderRouter({ appDir, overrides })` drops the `./` and the extension of
 * each file: it then takes `+native-intent.tsx` for a route and refuses to start. This table
 * keeps keys the router recognises, and loads each file only when the router asks for it,
 * like the original context.
 */
export function appRoutesWith(overrides: Record<string, ComponentType>): MockContextConfig {
  const routes: Record<string, unknown> = {};
  for (const file of routeFiles()) {
    Object.defineProperty(routes, file.replace(ROUTE_FILE, ''), {
      enumerable: true,
      get: () => jest.requireActual<object>(path.join(APP_DIR, file)),
    });
  }
  // The modules are loaded lazily, so their shape is only known to the router.
  return Object.assign(routes, overrides) as MockContextConfig;
}
