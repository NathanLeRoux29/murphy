import { memo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { capitalize, stepsAccessibilityLabel, stepsSummary } from '../format/activity';
import type { ActivityStep } from '../state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';

// Sizes of mockup B (#103), validated by the owner.
const ICON_SIZE = 14;
const FAILURE_DOT = 7;
const LIST_TEXT = 13;
const LIST_LINE = 20;

const HIDDEN = {
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants',
} as const;

const ICON_LINE = { strokeWidth: 1.8, strokeLinecap: 'round', fill: 'none' } as const;

/** The icon of each state, drawn on a 16 × 16 grid. */
const ICONS: Record<ActivityStep['state'], ReactElement> = {
  done: <Path d="M3.5 8.5l3 3 6-7" stroke={colors.textSecondary} {...ICON_LINE} />,
  failed: <Path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke={colors.danger} {...ICON_LINE} />,
  cancelled: (
    <>
      <Circle cx={8} cy={8} r={5} stroke={colors.textSecondary} {...ICON_LINE} />
      <Path d="M4.6 11.4l6.8-6.8" stroke={colors.textSecondary} {...ICON_LINE} />
    </>
  ),
  // Still running when read from the server: a still dot, nothing moves after the reply.
  running: <Circle cx={8} cy={8} r={4} fill={colors.accent} />,
};

/** What the list says of a step: its label with a capital, and how it ended. */
function stepText({ label, state }: ActivityStep): string {
  const text = capitalize(label);
  if (state === 'cancelled') return `${text} (interrompu)`;
  if (state === 'running') return `${text}…`;
  return text;
}

export interface StepsButtonProps {
  steps: readonly ActivityStep[];
  /** Whether « Ce que Murphy a fait » shows. */
  expanded: boolean;
  /** Called when the button is touched: shows or hides the list. */
  onToggle: () => void;
}

/**
 * « 3 étapes ⌄ », next to the pill of the sources (mockup B): it shows or hides what Murphy did,
 * with a red dot and « · 1 échec » when a step failed.
 */
export const StepsButton = memo(function StepsButton({
  steps,
  expanded,
  onToggle,
}: StepsButtonProps) {
  const failed = steps.some((step) => step.state === 'failed');
  return (
    <Pressable
      testID="steps-button"
      accessibilityRole="button"
      accessibilityLabel={stepsAccessibilityLabel(steps)}
      accessibilityHint={expanded ? 'Masque ce que Murphy a fait' : 'Affiche ce que Murphy a fait'}
      accessibilityState={{ expanded }}
      style={styles.button}
      onPress={onToggle}
    >
      {failed && <View testID="steps-failure-dot" style={styles.failureDot} {...HIDDEN} />}
      <Text style={styles.buttonText}>{stepsSummary(steps)}</Text>
      <Text
        testID="steps-chevron"
        style={[styles.buttonText, expanded && styles.chevronExpanded]}
        {...HIDDEN}
      >
        {'⌄'}
      </Text>
    </Pressable>
  );
});

/** « Ce que Murphy a fait »: each step in order, an icon for its state. */
export const StepList = memo(function StepList({ steps }: { steps: readonly ActivityStep[] }) {
  return (
    <View testID="steps-list" style={styles.list}>
      <Text accessibilityRole="header" style={styles.heading}>
        Ce que Murphy a fait
      </Text>
      {steps.map((step, index) => (
        // The steps are only ever added at the end: their place is their key.
        <View key={index} style={styles.row}>
          <View testID={`step-icon-${step.state}`} style={styles.icon} {...HIDDEN}>
            <Svg width={ICON_SIZE} height={ICON_SIZE} viewBox="0 0 16 16">
              {ICONS[step.state]}
            </Svg>
          </View>
          <Text
            testID="step-label"
            numberOfLines={2}
            style={[styles.label, step.state === 'failed' && styles.failedLabel]}
          >
            {stepText(step)}
          </Text>
        </View>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2] - 2,
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[1] + 2,
  },
  buttonText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  chevronExpanded: { transform: [{ rotate: '180deg' }] },
  failureDot: {
    width: FAILURE_DOT,
    height: FAILURE_DOT,
    borderRadius: FAILURE_DOT / 2,
    backgroundColor: colors.danger,
  },
  list: {
    marginHorizontal: spacing[4],
    marginBottom: spacing[2],
    paddingTop: spacing[2] + 2,
    gap: spacing[1] + 2,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  heading: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: LIST_TEXT,
  },
  row: { flexDirection: 'row', gap: spacing[2] },
  icon: { marginTop: (LIST_LINE - ICON_SIZE) / 2 },
  label: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: LIST_TEXT,
    lineHeight: LIST_LINE,
  },
  failedLabel: { color: colors.danger },
});
