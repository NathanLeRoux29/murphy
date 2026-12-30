import { router } from 'expo-router';
import { useEffect } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useNoticeStore } from '../state/notice';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Icon } from './Icon';
import { CircleCheck, X } from './icons';

/** How long a message stays, unless it is closed or its button pressed. */
export const NOTICE_MS = 10_000;

/**
 * The message of `useNoticeStore`, at the bottom of whatever screen is shown (#601): its text, its
 * button (« Voir la liste ») and a cross. It goes by itself after `NOTICE_MS`, when its button is
 * pressed, or by its cross; screen readers hear it as it comes.
 */
export function Notice() {
  const notice = useNoticeStore((state) => state.notice);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (notice === null) return undefined;
    // Le bouton est dit aussi : sans lui, rien n'apprend au lecteur d'écran qu'il y en a un.
    AccessibilityInfo.announceForAccessibility(
      notice.action === null ? notice.text : `${notice.text}. ${notice.action.label}`,
    );
    const timer = setTimeout(() => {
      useNoticeStore.getState().hide();
    }, NOTICE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [notice]);

  if (notice === null) return null;
  const { action } = notice;
  return (
    <View
      testID="notice"
      pointerEvents="box-none"
      style={[styles.place, { bottom: insets.bottom + spacing[4] }]}
    >
      <View style={styles.notice}>
        <Icon icon={CircleCheck} size={iconSize.small} color={colors.success} />
        <Text style={styles.text}>{notice.text}</Text>
        {action !== null && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action.label}
            style={styles.action}
            onPress={() => {
              useNoticeStore.getState().hide();
              router.push(action.href);
            }}
          >
            <Text style={styles.actionText}>{action.label}</Text>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fermer le message"
          style={styles.close}
          onPress={() => {
            useNoticeStore.getState().hide();
          }}
        >
          <Icon icon={X} size={iconSize.small} color={colors.textSecondary} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  place: { position: 'absolute', left: spacing[4], right: spacing[4] },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingLeft: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    backgroundColor: colors.userBubble,
  },
  text: {
    flex: 1,
    paddingVertical: spacing[3],
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  action: { minHeight: MIN_TOUCH, justifyContent: 'center', paddingHorizontal: spacing[2] },
  actionText: { color: colors.accent, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  close: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
