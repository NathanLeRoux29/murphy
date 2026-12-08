import { greetingsResponseSchema, type GreetingsResponse } from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the greetings' route (`GET /greetings`, #264): the opening screen's background
 * refresh uses it. Same rules as the API client (access code, no redirect, timeout).
 */
export interface GreetingsClient {
  /**
   * The greetings Murphy prepared for `date` (`AAAA-MM-JJ`, the phone's own day), empty until it
   * has prepared them; a greeting the app cannot read is left out by the schema's rules.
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
