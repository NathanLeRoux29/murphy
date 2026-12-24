import type { TrainingSessionType } from '@murphy/shared';
import type { LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MIN_TOUCH,
  radii,
  spacing,
  trainingColors,
} from '../theme';
import { Icon } from './Icon';
import { Dumbbell, Footprints, House, Moon, Mountain } from './icons';

/** The icon of each kind of session, and of a day of rest (design, « Appli »). */
const TYPE_ICONS = {
  gym: Dumbbell,
  home: House,
  run: Footprints,
  trail: Mountain,
  rest: Moon,
} as const;

/** A tile of the training: a Lucide icon on its dark square, violet unless told otherwise. */
export function IconTile({
  icon,
  color = colors.accent,
  testID,
}: {
  icon: LucideIcon;
  color?: string;
  testID?: string;
}) {
  return (
    <View style={styles.typeTile}>
      <Icon
        icon={icon}
        size={iconSize.menu}
        color={color}
        {...(testID !== undefined && { testID })}
      />
    </View>
  );
}

/** The tile of a session's kind: its Lucide icon, violet, or grey for a day of rest. */
export function SessionTypeIcon({ type }: { type: TrainingSessionType | 'rest' }) {
  return (
    <IconTile
      icon={TYPE_ICONS[type]}
      color={type === 'rest' ? colors.textSecondary : colors.accent}
      testID={`training-type-${type}`}
    />
  );
}

/** The small grey title above a card: « Cette semaine », « Mes douleurs »; something at right. */
export function SectionHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View style={styles.sectionHeader}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </Text>
      {children}
    </View>
  );
}

/** A read of a tab, or of a part of it, that failed: its message, and « Réessayer ». */
export function TabFailure({
  message,
  onRetry,
  testID = 'training-tab-failed',
}: {
  message: string;
  onRetry: () => void;
  testID?: string;
}) {
  return (
    <>
      <Text testID={testID} accessibilityLiveRegion="polite" style={styles.errorText}>
        {message}
      </Text>
      <RetryButton onPress={onRetry} />
    </>
  );
}

/** « Réessayer », after a failed read. */
export function RetryButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Réessayer"
      style={styles.retryButton}
      onPress={onPress}
    >
      <Text style={styles.retryText}>Réessayer</Text>
    </Pressable>
  );
}

/** The styles the tabs of the training share. */
export const trainingStyles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    overflow: 'hidden',
  },
  /** A line of a card, its separator under it. */
  row: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  /** The texts of a row, taking the room left. */
  rowTexts: { flex: 1, minWidth: 0 },
  rowName: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  rowMeta: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  /** The tab's content, its sections apart. */
  tab: { gap: spacing[2] },
});

const styles = StyleSheet.create({
  typeTile: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: trainingColors.typeTile,
  },
  sectionHeader: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[2],
    paddingHorizontal: spacing[1],
    paddingTop: spacing[2],
  },
  sectionTitle: {
    flexShrink: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  retryButton: {
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    alignSelf: 'flex-start',
    paddingHorizontal: spacing[4],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
