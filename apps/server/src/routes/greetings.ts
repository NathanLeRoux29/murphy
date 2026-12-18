import type { GreetingsResponse } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { invalidRequest } from '../errors.js';
import {
  DATE_FORMAT_MESSAGE,
  DATE_TOO_FAR_MESSAGE,
  greetingDateProblem,
} from '../greetings/dates.js';
import type { Greetings } from '../greetings/service.js';

interface GreetingRoutesOptions {
  greetings: Greetings;
}

export const greetingRoutes: FastifyPluginCallback<GreetingRoutesOptions> = (
  app,
  { greetings },
  done,
) => {
  /**
   * The greetings of a day, at once, empty while Murphy prepares them. The date is the phone's
   * own, checked against the server's today: one day of gap is taken, no more.
   */
  app.get('/greetings', (request): GreetingsResponse => {
    const date = (request.query as { date?: unknown }).date;
    const problem = greetingDateProblem(date, greetings.today());
    if (problem === 'format') throw invalidRequest(DATE_FORMAT_MESSAGE);
    if (problem === 'too_far') throw invalidRequest(DATE_TOO_FAR_MESSAGE);
    return greetings.forDate(date as string);
  });

  done();
};
