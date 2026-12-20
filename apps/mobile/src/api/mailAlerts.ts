import {
  mailAlertsClaimResponseSchema,
  mailBatchConversationResponseSchema,
  type MailAlertsClaimRequest,
  type MailAlertsClaimResponse,
  type MailBatchConversationResponse,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the important mails' routes (`/mail/alerts`, #443): the check of the background
 * task and of the foreground takes the alerts not delivered yet, and the touch on their
 * notification opens the conversation of the batch. Same rules as the API client (access code, no
 * redirect, timeout); an error keeps the server's message (the 404 of a batch no longer known).
 */
export interface MailAlertsClient {
  /**
   * Takes every alert not delivered yet in one batch. The same `claimId` gives back the same
   * answer: the phone keeps it before the call, and forgets it once the notification is shown.
   */
  claim(request: MailAlertsClaimRequest): Promise<MailAlertsClaimResponse>;
  /** The conversation of a batch, created or found again, and whether Murphy's turn is written. */
  batchConversation(batchId: string): Promise<MailBatchConversationResponse>;
}

export function createMailAlertsClient(deps: ApiClientDeps): MailAlertsClient {
  const request = createRequester(deps);

  return {
    async claim(body) {
      const data = await request({
        method: 'POST',
        path: '/mail/alerts/claim',
        body,
        status: 200,
        conversationRoute: false,
      });
      return validate(mailAlertsClaimResponseSchema, data);
    },
    async batchConversation(batchId) {
      const data = await request({
        method: 'POST',
        path: `/mail/alerts/batches/${encodeURIComponent(batchId)}/conversation`,
        status: 200,
        conversationRoute: false,
      });
      return validate(mailBatchConversationResponseSchema, data);
    },
  };
}
