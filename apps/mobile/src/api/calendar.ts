import { calendarStatusResponseSchema, type CalendarStatusResponse } from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the calendar's routes (`/calendar`): « Agenda › » of the screen Réglages › Google
 * uses it. Same rules as the API client (access code, no redirect, timeout).
 */
export interface CalendarClient {
  /**
   * The state of the owner's Google Calendar, with the calendars and the time zone when Google
   * answered; the route never carries a token (#239), and the app neither expects nor keeps one.
   */
  status(): Promise<CalendarStatusResponse>;
}

export function createCalendarClient(deps: ApiClientDeps): CalendarClient {
  const request = createRequester(deps);

  return {
    async status() {
      const data = await request({
        method: 'GET',
        path: '/calendar/status',
        status: 200,
        conversationRoute: false,
      });
      return validate(calendarStatusResponseSchema, data);
    },
  };
}
