import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontFamily, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { formatRecordingTime } from '../voice/recording';
import type { Dictation } from '../voice/useDictation';
import { useRecorderLevels } from '../voice/useVoiceRecorder';
import { Icon } from './Icon';
import { Check, X } from './icons';

/** Levels kept for the bars: more than the widest bar shows, the oldest are cut on the left. */
const LEVEL_BARS = 48;

/** Height of a bar in silence, and at the loudest (the height of the levels' row), in px. */
const BAR_MIN = 4;
const BAR_MAX = 28;

/**
 * The input bar while dictating (#413, mockup « Voix », section 1): ✕ to give up, the red dot, the
 * time recorded and the level of the microphone, then ✓ to finish, a wheel in its place while the
 * recognition writes.
 */
export function DictationBar({ dictation }: { dictation: Dictation }) {
  const transcribing = dictation.phase === 'transcribing';
  const { durationMs, levels } = useRecorderLevels(
    dictation.recorder,
    dictation.phase === 'recording',
    LEVEL_BARS,
  );
  const time = formatRecordingTime(durationMs);

  return (
    <View style={styles.line}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Abandonner la dictée"
        style={styles.plain}
        onPress={dictation.cancel}
      >
        <Icon icon={X} size={iconSize.medium} color={colors.text} />
      </Pressable>
      <View
        accessible
        accessibilityLabel={`Enregistrement en cours, ${time}`}
        style={styles.recording}
      >
        <View testID="dictation-dot" style={styles.dot} />
        <Text style={styles.time}>{time}</Text>
        <View testID="dictation-levels" style={styles.levels}>
          {levels.map((level, index) => (
            <View
              // Bars move left at each reading: their place is their identity.
              key={index}
              style={[styles.bar, { height: BAR_MIN + level * (BAR_MAX - BAR_MIN) }]}
            />
          ))}
        </View>
      </View>
      {transcribing ? (
        <View
          accessible
          accessibilityLabel="Reconnaissance en cours"
          accessibilityLiveRegion="polite"
          style={styles.plain}
        >
          <ActivityIndicator size={iconSize.medium} color={colors.text} />
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Terminer la dictée"
          style={[styles.plain, styles.finish]}
          onPress={dictation.finish}
        >
          <Icon icon={Check} size={iconSize.medium} color={colors.onPrimaryButton} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing[2] },
  plain: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
  },
  finish: { backgroundColor: colors.primaryButton },
  recording: {
    flex: 1,
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[1],
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger },
  time: {
    color: colors.text,
    fontFamily: fontFamily.semiBold,
    fontSize: 15,
    fontVariant: ['tabular-nums'],
  },
  levels: {
    flex: 1,
    height: BAR_MAX,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 3,
    overflow: 'hidden',
  },
  bar: { width: 3, borderRadius: 2, backgroundColor: colors.accent },
});
