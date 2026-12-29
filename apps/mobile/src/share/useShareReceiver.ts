import { router } from 'expo-router';
import { ShareIntentModule } from 'expo-share-intent';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import type { PickedFile } from '../documents/accepted';
import { RECIPE_LINK_MESSAGE } from '../format/recipes';
import { readSharedAddress, readSharedFiles } from './received';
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

/** Tells the module the share was taken: it forgets the one that opened the app. */
function forgetShare(): void {
  // Typed as async, the native function is not: either way, its failure changes nothing.
  Promise.resolve()
    .then(() => ShareIntentModule?.clearShareIntent(''))
    .catch(() => {
      // Already forgotten.
    });
}

/** What tells one share from another: the address and the name of each file, in order. */
function identityOf(files: readonly PickedFile[]): string {
  return JSON.stringify(files.map(({ uri, name }) => [uri, name]));
}

/**
 * « Partager vers Murphy » (Android): listens for the files another app shares to Murphy — at
 * launch, the share that opened the app; then each new share, the app already open — and puts
 * them in wait for « Nouvelle discussion », where it leads once the screens are `ready`: a share
 * always starts a new conversation, its files in the input bar. A page shared from the browser
 * puts « Garde cette recette <adresse> » there instead, not sent by itself (#587).
 */
export function useShareReceiver(ready: boolean): void {
  const pending = useSharedFilesStore((state) => state.pending);
  // The share already led to « Nouvelle discussion »: one trip per share.
  const led = useRef<Share | null>(null);
  // The last share taken: the module may give it again when the app comes back to the
  // foreground, and its files must not come twice.
  const lastTaken = useRef<string | null>(null);

  useEffect(() => {
    if (ShareIntentModule == null) return undefined;
    // Listening first: the answer to the question below comes through it.
    const subscription = ShareIntentModule.addListener('onChange', ({ value }) => {
      const files = readSharedFiles(value);
      // A page shared from the browser (#587): its address, to keep the recipe it holds.
      const address = files.length === 0 ? readSharedAddress(value) : null;
      if (files.length === 0 && address === null) return;
      // Taken: the module forgets it.
      forgetShare();
      const identity = address === null ? identityOf(files) : JSON.stringify(['text', address]);
      if (identity === lastTaken.current) return;
      lastTaken.current = identity;
      if (address === null) useSharedFilesStore.getState().receive(files);
      else useSharedFilesStore.getState().receive([], `${RECIPE_LINK_MESSAGE}${address}`);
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
