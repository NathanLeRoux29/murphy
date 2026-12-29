import type { Timer } from '@murphy/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { cookingTimerName } from '../format/cooking';
import { countdown, phoneTimeZone } from '../format/reminders';
import { clockTime } from '../reminders/texts';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Icon } from './Icon';
import { Timer as TimerIcon } from './icons';

/**
 * The progress of the cooking mode: one segment a step, violet up to the step on screen. Hidden
 * from the screen reader: « Étape X sur Y », written under it, already says it.
 */
export function CookingProgress({ index, total }: { index: number; total: number }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.progress}
    >
      {Array.from({ length: total }, (_, step) => (
        <View
          key={step}
          testID={step <= index ? 'cook-progress-on' : 'cook-progress-off'}
          style={[styles.segment, step <= index && styles.segmentOn]}
        />
      ))}
    </View>
  );
}

/**
 * A timer launched from the cooking mode (mockup, section 3): its countdown, what it counts for,
 * and « Arrêter ». The countdown moves each second, so it is never read out: the row says when
 * the timer rings.
 */
export function CookingTimerRow({
  timer,
  title,
  now,
  onStop,
}: {
  timer: Timer;
  title: string;
  now: number;
  onStop: () => void;
}) {
  const endsAt = Date.parse(timer.endsAt);
  const name = cookingTimerName(timer.label, title);
  return (
    <View testID="cook-timer" style={styles.timer}>
      <View
        accessible
        accessibilityLabel={`Minuteur ${name}, sonne à ${clockTime(endsAt, phoneTimeZone())}`}
        style={styles.timerInfo}
      >
        <Icon icon={TimerIcon} size={18} color={colors.accent} />
        <Text testID="cook-timer-countdown" style={styles.countdown}>
          {countdown(endsAt - now)}
        </Text>
        <Text numberOfLines={1} style={styles.timerLabel}>
          {name}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Arrêter le minuteur ${name}`}
        style={styles.stop}
        onPress={onStop}
      >
        <Text style={styles.stopText}>Arrêter</Text>
      </Pressable>
    </View>
  );
}

/** The commands the voice understands, shown while it listens (mockup, section 3). */
const COMMANDS =
  '« suivant », « précédent », « répète », « lance le minuteur », « combien de… ? », « stop »';

/** « J'écoute… » and the commands, while the microphone listens. */
export function CookingListening() {
  return (
    <View style={styles.voice}>
      <View style={styles.dot} />
      <Text style={styles.voiceText}>
        <Text style={styles.voiceStrong}>J’écoute… </Text>
        {COMMANDS}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  progress: { flexDirection: 'row', gap: 4 },
  segment: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong },
  segmentOn: { backgroundColor: colors.accent },
  timer: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingLeft: 14,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    backgroundColor: colors.accentDim,
  },
  timerInfo: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  countdown: {
    color: colors.accent,
    fontFamily: fontFamily.extraBold,
    fontSize: 24,
    fontVariant: ['tabular-nums'],
  },
  timerLabel: { flex: 1, color: colors.textStrong, fontFamily: fontFamily.regular, fontSize: 14 },
  stop: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
  },
  stopText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: 14,
  },
  voice: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger },
  voiceText: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  voiceStrong: { color: colors.textStrong, fontFamily: fontFamily.bold },
});
