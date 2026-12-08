import { greetingsResponseSchema, type GreetingsResponse } from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The delay of the greetings' read, in ms. It is also the server check of the opening screen
 * (#298): the read made at each visit must answer, or fail as `offline`, within 3 seconds, so
 * that « Murphy fait dodo » shows then and not later.
 */
export const GREETINGS_TIMEOUT_MS = 3_000;

/**
 * The client of the greetings' route (`GET /greetings`, #264): the opening screen's background
 * refresh uses it. Same rules as the API client (access code, no redirect, timeout).
 */
export interface GreetingsClient {
  /**
   * The greetings Murphy prepared for `date` (`AAAA-MM-JJ`, the phone's own day), empty until it
   * has prepared them. The whole answer must match the shared schema: one unreadable greeting
   * makes the whole answer fail, as `invalid-response`.
   */
  list(date: string): Promise<GreetingsResponse>;
}

export function createGreetingsClient(deps: ApiClientDeps): GreetingsClient {
  const request = createRequester(deps);

  return {
    async list(date) {
      const data = await request({
        method: 'GET',
        path: `/greetings?date=${encodeURIComponent(date)}`,
        status: 200,
        conversationRoute: false,
      });
      return validate(greetingsResponseSchema, data);
    },
  };
}
