import { actionSchema, type Action, type ActionArgs } from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * How long a decision may take, in ms: confirming waits for the service the action writes to
 * (GitHub for an issue), whose own delay the server bounds. Longer than an ordinary request.
 */
export const ACTION_TIMEOUT_MS = 30_000;

/**
 * The client of the routes of the actions Murphy proposes (`/actions/:id`), for the card under a
 * reply. Same rules as the API client (access code, no redirect, timeout); a 404 keeps the
 * server's message (« Action introuvable. »), since it is not about a conversation. Each route
 * answers with the action as it stands now.
 */
export interface ActionClient {
  /** New arguments, while the action is `pending` only: the server rebuilds its card. */
  editAction(id: string, args: ActionArgs): Promise<Action>;
  /**
   * `confirm` carries the action out and waits for its end (`done` or `failed`); `cancel` drops
   * it; `review` rereads the service and rebuilds the card of a `failed` action whose target
   * changed elsewhere, which goes back to `pending`.
   */
  decideAction(id: string, decision: 'confirm' | 'cancel' | 'review'): Promise<Action>;
}

/** `/actions/:id`, with the id encoded: it is appended to the server address as is. */
function actionPath(id: string): string {
  return `/actions/${encodeURIComponent(id)}`;
}

export function createActionClient(deps: ApiClientDeps): ActionClient {
  const request = createRequester({ timeoutMs: ACTION_TIMEOUT_MS, ...deps });

  return {
    async editAction(id, args) {
      const data = await request({
        method: 'PATCH',
        path: actionPath(id),
        body: { args },
        status: 200,
        conversationRoute: false,
      });
      return validate(actionSchema, data);
    },
    async decideAction(id, decision) {
      const data = await request({
        method: 'POST',
        path: `${actionPath(id)}/decision`,
        body: { decision },
        status: 200,
        conversationRoute: false,
      });
      return validate(actionSchema, data);
    },
  };
}
