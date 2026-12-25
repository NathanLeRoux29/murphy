import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { failureMessage, failureOf } from '../api/errors';
import { isOffline } from '../training/offline';

/**
 * How a read of a screen stands: redone each time the screen comes on focus. `refreshFailed`: a
 * new read failed while this value was shown (#520); the value stays, the screen says it.
 */
export type FocusLoad<T> =
  | { stage: 'loading' }
  /** `offline`: the read did not reach the server (#463), for a screen to say it its own way. */
  | { stage: 'failed'; message: string; offline?: true }
  | { stage: 'ready'; value: T; refreshFailed?: true };

/**
 * A value read from the server as the screen comes on focus (back from another screen included),
 * with its failure in French, as the Lists screen reads its lists. A new read cancels the one
 * still on its way, and the screen's closing cancels the last: nothing stale is written. A read
 * that fails while a value is shown keeps it, marked `refreshFailed` (#520): the screen shows
 * « Pas pu actualiser · Réessayer » (`RefreshFailed`); with nothing shown yet, the failure is said
 * instead. `read` must keep its
 * identity from one render to the next (a module's function, or `useCallback`).
 *
 * `preview` (#463), a value to show at once while `read` is on its way — the copy kept on the
 * phone, when the server is already out of reach: it is shown only while nothing else is, and
 * the answer of `read` replaces it. Same rule of identity as `read`.
 */
export function useFocusLoad<T>(
  read: () => Promise<T>,
  preview?: () => Promise<T | null>,
): {
  load: FocusLoad<T>;
  /**
   * « Réessayer »: the loading comes back, then the read is made again; a value shown stays
   * while it is read again, without its band.
   */
  retry: () => void;
  /** Reads again, the value shown until the answer comes. */
  reread: () => void;
} {
  const [load, setLoad] = useState<FocusLoad<T>>({ stage: 'loading' });
  const cancelPending = useRef<(() => void) | null>(null);

  const start = useCallback(() => {
    cancelPending.current?.();
    let current = true;
    let settled = false;
    void preview?.().then(
      (value) => {
        if (!current || settled || value === null) return;
        setLoad((shown) => (shown.stage === 'ready' ? shown : { stage: 'ready', value }));
      },
      () => undefined,
    );
    read().then(
      (value) => {
        settled = true;
        if (current) setLoad({ stage: 'ready', value });
      },
      (error: unknown) => {
        settled = true;
        if (!current) return;
        const failed: FocusLoad<T> = {
          stage: 'failed',
          message: failureMessage(failureOf(error)),
          ...(isOffline(error) && { offline: true }),
        };
        setLoad((shown) =>
          shown.stage === 'ready'
            ? { stage: 'ready', value: shown.value, refreshFailed: true }
            : failed,
        );
      },
    );
    const cancel = () => {
      current = false;
    };
    cancelPending.current = cancel;
    return cancel;
  }, [read, preview]);

  useFocusEffect(useCallback(() => start(), [start]));

  useEffect(
    () => () => {
      cancelPending.current?.();
    },
    [],
  );

  const retry = useCallback(() => {
    setLoad((shown) =>
      shown.stage === 'ready' ? { stage: 'ready', value: shown.value } : { stage: 'loading' },
    );
    start();
  }, [start]);

  return { load, retry, reread: start };
}
