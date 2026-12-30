/**
 * The first `renderRouter` of a test file requires every route of `src/app` (Expo Router's
 * synchronous import mode in tests), and with them FlashList, react-native-marked, marked… On a
 * cold Jest cache (always the case in CI) Babel transforms all of them then: about 2.5 s on an
 * idle machine, more than the 5 s test budget under load (`pnpm check` runs the server tests at
 * the same time). The test that happened to come first then timed out, and the ones after it
 * inherited its unfinished render.
 *
 * Loading the routes in `beforeAll` keeps this one-time cost out of the tests: the tests keep
 * Jest's 5 s budget, and only this load gets a longer one.
 *
 * Usage: `beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);`
 */
export const ROUTE_LOAD_TIMEOUT_MS = 60_000;

export function preloadRoutes(): void {
  // Through the module registry, mocks included: renderRouter then finds them already loaded.
  jest.requireActual('../src/app/_layout');
  jest.requireActual('../src/app/(drawer)/_layout');
  jest.requireActual('../src/app/(drawer)/index');
  jest.requireActual('../src/app/settings');
  jest.requireActual('../src/app/personality');
  jest.requireActual('../src/app/memory');
  jest.requireActual('../src/app/reminders');
  jest.requireActual('../src/app/(drawer)/c/[id]');
  jest.requireActual('../src/app/(drawer)/lists');
  jest.requireActual('../src/app/(drawer)/training');
  jest.requireActual('../src/app/lists/[id]');
  jest.requireActual('../src/app/recipes/index');
  jest.requireActual('../src/app/recipes/[id]');
  jest.requireActual('../src/app/recipes/edit');
  jest.requireActual('../src/app/recipes/settings');
  jest.requireActual('../src/app/recipes/[id]/cook');
  jest.requireActual('../src/app/exercises/[id]');
  jest.requireActual('../src/app/credits');
  jest.requireActual('../src/app/google-settings');
  jest.requireActual('../src/app/services');
  jest.requireActual('../src/app/services/add');
  jest.requireActual('../src/app/services/[id]');
  jest.requireActual('../src/app/hands-free');
}
