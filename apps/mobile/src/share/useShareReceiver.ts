import { router } from 'expo-router';
import { ShareIntentModule } from 'expo-share-intent';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { readSharedFiles } from './received';
import { useSharedFilesStore, type Share } from './store';

/** Asks the module for the share that opened the app, if any: it answers through `onChange`. */
function askForShare(): void {
  // Typed as returning a string, the native function is async: its failure is a rejection.
  Promise.resolve()
    .then(() => ShareIntentModule?.getShareIntent(''))
    .catch(() => {
      // Nothing to read: the app was opened some other way.
    });
}

/**
 * « Partager vers Murphy » (Android): listens for the files another app shares to Murphy — at
 * launch, the share that opened the app; then each new share, the app already open — and puts
 * them in wait for « Nouvelle discussion », where it leads once the screens are `ready`: a share
 * always starts a new conversation, its files in the input bar.
 */
export function useShareReceiver(ready: boolean): void {
  const pending = useSharedFilesStore((state) => state.pending);
  // The share already led to « Nouvelle discussion »: one trip per share.
  const led = useRef<Share | null>(null);

  useEffect(() => {
    if (ShareIntentModule == null) return undefined;
    // Listening first: the answer to the question below comes through it.
    const subscription = ShareIntentModule.addListener('onChange', ({ value }) => {
      const files = readSharedFiles(value);
      if (files.length > 0) useSharedFilesStore.getState().receive(files);
    });
    askForShare();
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') askForShare();
    });
    return () => {
      subscription.remove();
      appState.remove();
    };
  }, []);

  useEffect(() => {
    if (!ready || pending === null || led.current === pending) return;
    led.current = pending;
    router.navigate('/');
  }, [ready, pending]);
}
