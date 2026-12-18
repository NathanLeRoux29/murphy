import { briefingSettingsSchema, type BriefingSettings } from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the morning briefing's routes (`/briefing`): the screen « Briefing du matin » and
 * the programming of its notification will use it. Same rules as the API client (access code, no
 * redirect, timeout); a 400 keeps the server's message.
 */
export interface BriefingClient {
  /** The stored settings, or the default ones (on, at 07:30) when none are stored. */
  getSettings(): Promise<BriefingSettings>;
  /** Replaces the settings: gives them back as the server stored them. */
  putSettings(settings: BriefingSettings): Promise<BriefingSettings>;
}

export function createBriefingClient(deps: ApiClientDeps): BriefingClient {
  const request = createRequester(deps);

  return {
    async getSettings() {
      const data = await request({
        method: 'GET',
        path: '/briefing/settings',
        status: 200,
        conversationRoute: false,
      });
      return validate(briefingSettingsSchema, data);
    },
    async putSettings(settings) {
      const data = await request({
        method: 'PUT',
        path: '/briefing/settings',
        body: settings,
        status: 200,
        conversationRoute: false,
      });
      return validate(briefingSettingsSchema, data);
    },
  };
}
