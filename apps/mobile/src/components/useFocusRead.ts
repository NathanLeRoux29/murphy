import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

/**
 * A value read from the server each time the screen comes on focus (back from another screen
 * included); `null` until read, and when the read fails: nothing stale is kept from an earlier
 * read, and the screen stays usable without the value. Nothing is sent by the read itself when
 * it cannot be made (no saved settings, say): the read fails before any request.
 */
export function useFocusRead<T>(read: () => Promise<T>): T | null {
  const [value, setValue] = useState<T | null>(null);
  useFocusEffect(
    useCallback(() => {
      let current = true;
      read().then(
        (result) => {
          if (current) setValue(result);
        },
        () => {
          // The failure is dropped: the value is only left out, not kept from an earlier read.
          if (current) setValue(null);
        },
      );
      return () => {
        // A read that answers after the screen lost focus is stale: ignored.
        current = false;
      };
    }, [read]),
  );
  return value;
}
