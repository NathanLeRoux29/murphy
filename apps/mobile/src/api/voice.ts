import { voiceStatusResponseSchema, type VoiceStatusResponse } from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the voice routes (`/voice`, #410): the app reads with it what the voice services
 * of the server can do, at start and when the Réglages open. Same rules as the API client (access
 * code, no redirect, timeout).
 */
export interface VoiceClient {
  /**
   * Whether the recognition and the voice are ready, with their models, the voices offered and the
   * voice by default. A service slow or absent comes as `ready: false`, never as a failure.
   */
  status(): Promise<VoiceStatusResponse>;
}

export function createVoiceClient(deps: ApiClientDeps): VoiceClient {
  const request = createRequester(deps);

  return {
    async status() {
      const data = await request({
        method: 'GET',
        path: '/voice',
        status: 200,
        conversationRoute: false,
      });
      return validate(voiceStatusResponseSchema, data);
    },
  };
}
