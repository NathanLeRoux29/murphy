import type { LucideIcon } from 'lucide-react-native';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { capitalize, stepsAccessibilityLabel, stepsSummary } from '../format/activity';
import type { ActivityStep } from '../state/messages';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, spacing } from '../theme';
import { Chevron } from './Chevron';
import { HIDDEN } from './common';
import { Icon } from './Icon';
import { Ban, Check, X } from './icons';

// Sizes of mockup B (#103), validated by the owner.
const FAILURE_DOT = 7;
const LIST_LINE = 20;
/** The icons sit on a 14 px box, their line at 1.6 px on screen, like the drawings they replace. */
const STEP_STROKE = 1.6;
/** The line of the arguments of a tool of a service, under its step: the maquette's code size. */
const DETAIL_SIZE = 12;
const DETAIL_LINE = 18;

/** The Lucide icon of each state (issue #273); the running one is still a plain dot. */
const ICONS: Record<
  Exclude<ActivityStep['state'], 'running'>,
  { icon: LucideIcon; color: string }
> = {
  done: { icon: Check, color: colors.textSecondary },
  failed: { icon: X, color: colors.danger },
  cancelled: { icon: Ban, color: colors.textSecondary },
};

/** The icon of a step's state, for the eye only: the drawn element carries the mask and the id. */
function StepIcon({ state }: { state: ActivityStep['state'] }) {
  if (state === 'running') {
    // Still running when read from the server: a still dot, nothing moves after the reply.
    return <View style={styles.runningDot} testID={`step-icon-${state}`} {...HIDDEN} />;
  }
  const drawn = ICONS[state];
  return (
    <Icon
      icon={drawn.icon}
      size={iconSize.step}
      color={drawn.color}
      strokeWidth={STEP_STROKE}
      nonScalingStroke
      testID={`step-icon-${state}`}
    />
  );
}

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
 * « 3 étapes », with its chevron, next to the pill of the sources (mockup B): it shows or hides
 * what Murphy did, with a red dot and « · 1 échec » when a step failed.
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
      <Chevron testID="steps-chevron" expanded={expanded} />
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
          <View style={styles.icon}>
            <StepIcon state={step.state} />
          </View>
          <View style={styles.texts}>
            <Text
              testID="step-label"
              numberOfLines={2}
              style={[styles.label, step.state === 'failed' && styles.failedLabel]}
            >
              {stepText(step)}
            </Text>
            {step.detail !== undefined && (
              // The arguments of a tool of a service (« query : vélo »): plain text, one line.
              <Text testID="step-detail" numberOfLines={1} style={styles.detail}>
                {step.detail}
              </Text>
            )}
          </View>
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
  failureDot: {
    width: FAILURE_DOT,
    height: FAILURE_DOT,
    borderRadius: FAILURE_DOT / 2,
    backgroundColor: colors.danger,
  },
  runningDot: {
    width: FAILURE_DOT,
    height: FAILURE_DOT,
    borderRadius: FAILURE_DOT / 2,
    backgroundColor: colors.accent,
    // Centred in an icon's box, like the states Lucide draws.
    marginTop: (iconSize.step - FAILURE_DOT) / 2,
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
    fontSize: fontSize.caption,
  },
  row: { flexDirection: 'row', gap: spacing[2] },
  icon: { width: iconSize.step, alignItems: 'center', marginTop: (LIST_LINE - iconSize.step) / 2 },
  texts: { flex: 1 },
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    lineHeight: LIST_LINE,
  },
  failedLabel: { color: colors.danger },
  /** The arguments under the step, smaller (spec MCP, « Dans la discussion »). */
  detail: {
    color: colors.textSecondary,
    fontFamily: fontFamily.mono,
    fontSize: DETAIL_SIZE,
    lineHeight: DETAIL_LINE,
  },
});
