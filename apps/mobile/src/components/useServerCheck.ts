import { useCallback, useState } from 'react';

import { checkApi } from '../api';
import { failureOf } from '../api/errors';
import { useConversationStore } from '../state/conversations';
import { refresh } from '../state/refresh';

export interface ServerCheck {
  offline: boolean;
  /** Whether « Réessayer » is waiting for `/health`. */
  checking: boolean;
  retry: () => void;
}

/**
 * Whether the server is unreachable, from the calls of the whole app, and « Réessayer »: asks
 * `/health` (the button is disabled meanwhile), on the short delay of the server check
 * (`checkApi`): a check must not hang the screen for 15 s. An answer makes the server reachable
 * and reads the list and the open conversation again; a failure is reported like that of any call
 * (a refused code opens Réglages), except an `offline` one that comes once another call has
 * succeeded meanwhile: it is out of date. Shared by the offline banner and the opening screen's
 * own « Réessayer » (#298): the same check, said once.
 */
export function useServerCheck(): ServerCheck {
  const offline = useConversationStore((state) => state.connectivity === 'offline');
  const [checking, setChecking] = useState(false);

  const retry = useCallback(() => {
    setChecking(true);
    checkApi
      .health()
      .then(
        () => {
          useConversationStore.getState().reportSuccess();
          void refresh();
        },
        (error: unknown) => {
          const failure = failureOf(error);
          const store = useConversationStore.getState();
          if (failure.kind === 'offline' && store.connectivity === 'online') return;
          store.reportFailure(failure, null);
        },
      )
      .finally(() => {
        setChecking(false);
      });
  }, []);

  return { offline, checking, retry };
}
