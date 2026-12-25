import { useEffect, useMemo, type ReactElement, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { failureMessage } from '../api/errors';
import { useOfflineBandStore } from '../state/offlineBand';
import { useOpeningScreenStore } from '../state/openingScreen';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Murphy } from './Murphy';
import { useAutoReconnect, useServerCheck } from './useServerCheck';

const MASCOT_SIZE = 32;

/** What screen readers say when the banner appears: « Murphy fait dodo : impossible… ». */
const ANNOUNCEMENT = failureMessage({ kind: 'offline' });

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
 *
 * Over the opening screen, it stays out of the way: that screen shows « Murphy fait dodo » in
 * full when the server is unreachable (#298), and the banner would say it twice. The screen
 * declares when it is in view (`useOpeningScreenStore`). The screens of the training do the same
 * (`useOfflineBandStore`, #463): they show their own band « Hors connexion ». The others keep the
 * banner. The
 * announcement of the state stays here though: this component is mounted whatever the screen, and
 * says it once, each time the server becomes unreachable.
 */
export function OfflineBanner({ children }: { children: ReactNode }): ReactElement {
  const insets = useSafeAreaInsets();
  const { offline, checking, retry } = useServerCheck();
  // Mounted whatever the screen: the one place that asks the server again by itself.
  useAutoReconnect();
  const openingInView = useOpeningScreenStore((state) => state.inView);
  const ownBandInView = useOfflineBandStore((state) => state.screens > 0);
  useAnnounceWhenOffline(offline);
  const shown = offline && !openingInView && !ownBandInView;
  const screenInsets = useMemo(() => (shown ? { ...insets, top: 0 } : insets), [shown, insets]);

  return (
    <View style={styles.container}>
      {shown && (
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
