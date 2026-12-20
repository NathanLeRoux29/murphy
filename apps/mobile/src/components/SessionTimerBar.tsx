import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatCountdown } from '../format/trainingSession';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, spacing } from '../theme';
import { Icon } from './Icon';
import { Timer } from './icons';
import { useSessionTimer } from './sessionTimer';

/**
 * The band of a session's timer (#406, #407), fixed at the bottom of the session's screen and of
 * the sheet of an exercise opened from it, above the gesture bar: « Repos 1:24 · Passer », the
 * countdown « Gainage 3 · Annuler », then « Gainage 0:32 · Arrêter ». Nothing when the session's
 * own timer does not run. Placed after the content that scrolls, which ends above it.
 */
export function SessionTimerBar({ sessionId }: { sessionId: string | undefined }) {
  const insets = useSafeAreaInsets();
  const timer = useSessionTimer((state) => state.timer);
  const stop = useSessionTimer((state) => state.stop);
  if (timer === null || sessionId === undefined || timer.sessionId !== sessionId) return null;

  const rest = timer.kind === 'rest';
  const label = rest ? 'Repos' : timer.set.name;
  const time =
    timer.kind === 'countdown' ? String(timer.remaining) : formatCountdown(timer.remaining);
  const action = rest ? 'Passer' : timer.kind === 'countdown' ? 'Annuler' : 'Arrêter';
  const actionLabel = rest ? 'Passer le repos' : `${action} le minuteur`;
  return (
    <View
      testID={rest ? 'session-rest' : 'session-work'}
      style={[styles.band, { paddingBottom: insets.bottom }]}
    >
      <View style={styles.row}>
        <Icon icon={Timer} size={iconSize.menu} color={colors.accent} />
        <Text numberOfLines={1} style={styles.label}>
          {label}
        </Text>
        <Text style={styles.time}>{time}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          style={styles.action}
          onPress={stop}
        >
          <Text style={styles.actionText}>{action}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  band: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.accentDim,
  },
  row: {
    minHeight: MIN_TOUCH + spacing[2],
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingLeft: spacing[4],
    paddingRight: spacing[2],
  },
  label: {
    flexShrink: 1,
    color: colors.text,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.body,
  },
  time: {
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: 20,
    fontVariant: ['tabular-nums'],
  },
  action: {
    marginLeft: 'auto',
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
  },
  actionText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
