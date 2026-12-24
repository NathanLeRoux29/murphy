import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { checkApi } from '../api';
import { failureOf } from '../api/errors';
import { listenForeground, useConversationStore } from '../state/conversations';
import { refresh } from '../state/refresh';
import { syncWithServer } from '../state/serverSync';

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
 * and reads the list and the open conversation again, with the synchronisations of the return to
 * the foreground (`reconnected`); a failure is reported like that of any call
 * (a refused code opens Réglages), except an `offline` one that comes once another call has
 * succeeded meanwhile: it is out of date. Shared by the offline banner and the opening screen's
 * own « Réessayer » (#298): the same check, said once.
 */
/**
 * The server found again: the list and the open conversation are read again, and what the return
 * to the foreground synchronises follows (#520) — the queues kept offline leave now.
 */
function reconnected(): void {
  void refresh();
  syncWithServer();
}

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
          reconnected();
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

/** How often the server is asked again while it is unreachable and the app on show (#520). */
const RECONNECT_INTERVAL_MS = 15_000;

/**
 * Asks `/health` again every 15 s while the server is unreachable and the app is on show (#520):
 * the network back, the banner goes and the list and the open conversation are read again,
 * without a press on « Réessayer ». Stops once the server is reachable, or in the background. A
 * failure changes nothing and says nothing: the banner already says it. Mounted once, by the
 * banner, which stays whatever the screen.
 */
export function useAutoReconnect(): void {
  const offline = useConversationStore((state) => state.connectivity === 'offline');
  const [active, setActive] = useState(() => AppState.currentState !== 'background');

  useEffect(
    () =>
      listenForeground(
        AppState,
        () => {
          setActive(true);
        },
        () => {
          setActive(false);
        },
      ),
    [],
  );

  useEffect(() => {
    if (!offline || !active) return undefined;
    const timer = setInterval(() => {
      checkApi.health().then(
        () => {
          const store = useConversationStore.getState();
          // Another call already found the server: it read what it needed.
          if (store.connectivity !== 'offline') return;
          store.reportSuccess();
          reconnected();
        },
        () => undefined,
      );
    }, RECONNECT_INTERVAL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [offline, active]);
}
