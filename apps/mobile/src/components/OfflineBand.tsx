import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useConversationStore } from '../state/conversations';
import { useOfflineBandStore } from '../state/offlineBand';
import { colors, fontFamily, fontSize, iconSize, radii, spacing } from '../theme';
import { Icon } from './Icon';
import { RefreshCw, WifiOff } from './icons';

/**
 * The discreet band « Hors connexion » of the training (#463, mockup sections 1, 2 and 6), at the
 * top of a screen: « Hors connexion », completed by what the screen knows (`detail`: « semaine
 * gardée mer. 24 à 18:02 », « 3 séries en attente »).
 */
export function OfflineBand({ detail }: { detail?: string | null }) {
  const label = detail == null ? 'Hors connexion' : `Hors connexion, ${detail}`;
  return (
    <View
      testID="offline-band"
      accessible
      accessibilityLabel={label}
      accessibilityLiveRegion="polite"
      style={styles.band}
    >
      <Icon icon={WifiOff} size={iconSize.small} color={colors.warning} />
      <Text style={styles.text}>
        Hors connexion
        {detail != null && <Text style={styles.detail}>{` · ${detail}`}</Text>}
      </Text>
    </View>
  );
}

/**
 * The band while what waited leaves, the network back (#463, mockup section 5): « Envoi de 3
 * séries… ». It goes once everything has left.
 */
export function SendingBand({ text }: { text: string }) {
  return (
    <View
      testID="sending-band"
      accessible
      accessibilityLabel={text}
      accessibilityLiveRegion="polite"
      style={[styles.band, styles.sending]}
    >
      <Icon icon={RefreshCw} size={iconSize.small} color={colors.accent} />
      <Text style={styles.sendingText}>{text}</Text>
    </View>
  );
}

/** Whether the server is out of reach, for the whole app (`connectivity`). */
export function useOffline(): boolean {
  return useConversationStore((state) => state.connectivity === 'offline');
}

/**
 * Declares, while the screen is in view, that it shows its own band: the banner « Murphy fait
 * dodo » steps aside (`useOfflineBandStore`).
 */
export function useOwnOfflineBand(): void {
  useFocusEffect(
    useCallback(() => {
      useOfflineBandStore.getState().enter();
      return () => {
        useOfflineBandStore.getState().leave();
      };
    }, []),
  );
}

/**
 * Calls `reread` when the server can be reached again after it could not: what was shown from
 * the copy, or « … s'affichera avec le réseau », is read from the server.
 */
export function useRereadOnReconnect(reread: () => unknown): void {
  const offline = useOffline();
  const wasOffline = useRef(offline);
  useEffect(() => {
    const back = wasOffline.current && !offline;
    wasOffline.current = offline;
    if (back) reread();
  }, [offline, reread]);
}

const styles = StyleSheet.create({
  band: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    minHeight: 36,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderRadius: radii.control,
    backgroundColor: colors.warningBackground,
  },
  text: {
    flexShrink: 1,
    color: colors.warning,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  detail: { color: colors.textSecondary, fontFamily: fontFamily.medium },
  sending: { backgroundColor: colors.accentDim },
  sendingText: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
});
