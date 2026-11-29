import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { api } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { useConversationStore } from '../state/conversations';
import { refresh } from '../state/refresh';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Murphy } from './Murphy';

const MASCOT_SIZE = 32;

/** What screen readers say when the banner appears: « Murphy fait dodo : impossible… ». */
const ANNOUNCEMENT = failureMessage({ kind: 'offline' });

interface ServerCheck {
  offline: boolean;
  /** Whether « Réessayer » is waiting for `/health`. */
  checking: boolean;
  retry: () => void;
}

/**
 * Whether the server is unreachable, from the calls of the whole app, and « Réessayer »: asks
 * `/health` (the button is disabled meanwhile). An answer makes the server reachable and reads
 * the list and the open conversation again; a failure is reported like that of any call (a
 * refused code opens Réglages), except an `offline` one that comes once another call has
 * succeeded meanwhile: it is out of date.
 */
function useServerCheck(): ServerCheck {
  const offline = useConversationStore((state) => state.connectivity === 'offline');
  const [checking, setChecking] = useState(false);

  const retry = useCallback(() => {
    setChecking(true);
    api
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

/**
 * Announces the banner each time it appears. On iOS the live region (`accessibilityLiveRegion`)
 * says nothing: only this announcement does.
 */
function useAnnounceWhenOffline(offline: boolean): void {
  // Runs only when `offline` changes: once each time the server becomes unreachable.
  useEffect(() => {
    if (offline) AccessibilityInfo.announceForAccessibility(ANNOUNCEMENT);
  }, [offline]);
}

/**
 * « Murphy fait dodo » above `children` (the screens) while the server is unreachable. The banner
 * then takes the top safe-area margin: the screens below get none, or the status bar's height
 * would be left empty twice. It goes away as soon as any call to the server succeeds.
 */
export function OfflineBanner({ children }: { children: ReactNode }): ReactElement {
  const insets = useSafeAreaInsets();
  const { offline, checking, retry } = useServerCheck();
  useAnnounceWhenOffline(offline);
  const screenInsets = useMemo(() => (offline ? { ...insets, top: 0 } : insets), [offline, insets]);

  return (
    <View style={styles.container}>
      {offline && (
        <View
          testID="offline-banner"
          style={[styles.banner, { paddingTop: insets.top + spacing[2] }]}
        >
          <Murphy mood="dodo" size={MASCOT_SIZE} accessible={false} />
          <View
            accessible
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={styles.text}
          >
            <Text style={styles.title}>Murphy fait dodo</Text>
            <Text style={styles.detail}>Impossible de joindre le serveur.</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            // Longer than what it shows: the screen below may have its own « Réessayer ».
            accessibilityLabel="Réessayer de joindre le serveur"
            // `disabled` already adds `accessibilityState.disabled`.
            accessibilityState={{ busy: checking }}
            disabled={checking}
            style={styles.button}
            onPress={retry}
          >
            {checking ? (
              <ActivityIndicator color={colors.accent} />
            ) : (
              <Text style={styles.buttonText}>Réessayer</Text>
            )}
          </Pressable>
        </View>
      )}
      {/* Always here, offline or not: the screens are never mounted again. */}
      <SafeAreaInsetsContext.Provider value={screenInsets}>
        {children}
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}

/** For the root navigator's `layout`: the banner above every screen. */
export function offlineBannerLayout({ children }: { children: ReactNode }): ReactElement {
  return <OfflineBanner>{children}</OfflineBanner>;
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[4],
    paddingBottom: spacing[2],
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderStrong,
  },
  text: { flex: 1 },
  title: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  detail: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  button: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  buttonText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
