import { memo } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import type { ToolActivity } from '../state/messages';
import { colors, fontFamily, fontSize, radii, spacing } from '../theme';

/** A label the server cut at its length limit may already end with « … »: one is enough. */
const TRAILING_ELLIPSIS = /…$/;

/** What a screen reader says of a bubble: the sentence, and how far the tool got. */
function accessibilityLabelOf({ label, state }: ToolActivity): string {
  const sentence = `Murphy ${label}`;
  if (state === 'running') return `${sentence}, en cours`;
  return state === 'cancelled' ? `${sentence}, annulé` : sentence;
}

/**
 * A tool call of Murphy, discreet, in his reply: « Murphy regarde la météo à Villebidon… » with a
 * small spinner while it runs, the label in the past tense once done, « annulé » when the reply
 * ended before the result. The label is the server's French text, shown as is after « Murphy ».
 */
export const ToolBubble = memo(function ToolBubble({ tool }: { tool: ToolActivity }) {
  const running = tool.state === 'running';
  return (
    <View
      testID="tool-bubble"
      accessibilityLabel={accessibilityLabelOf(tool)}
      style={styles.bubble}
    >
      {running && (
        // The text already says it runs: the spinner is for the eye only.
        <ActivityIndicator
          testID="tool-running"
          size="small"
          color={colors.accent}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.spinner}
        />
      )}
      <Text style={[styles.label, running && styles.running]}>
        {running ? `Murphy ${tool.label.replace(TRAILING_ELLIPSIS, '')}…` : `Murphy ${tool.label}`}
      </Text>
      {tool.state === 'cancelled' && <Text style={styles.cancelled}>annulé</Text>}
    </View>
  );
});

const styles = StyleSheet.create({
  bubble: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    maxWidth: '100%',
    marginBottom: spacing[1],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1],
    borderRadius: radii.bubble,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  spinner: { transform: [{ scale: 0.8 }] },
  label: {
    flexShrink: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  running: { color: colors.text },
  cancelled: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
});
