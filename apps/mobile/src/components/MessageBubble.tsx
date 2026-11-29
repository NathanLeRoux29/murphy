import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

export interface MessageBubbleProps {
  content: string;
  /** Called with the text on a long press. */
  onCopy: (content: string) => void;
  /**
   * Given for a message the server did not get: « Non envoyé · Réessayer » shows under the
   * bubble, and « Réessayer » calls it.
   */
  onResend?: (() => void) | undefined;
}

/** A message of the user: a bubble on the right, its text as typed (no Markdown). */
export const MessageBubble = memo(function MessageBubble({
  content,
  onCopy,
  onResend,
}: MessageBubbleProps) {
  return (
    <>
      <Pressable
        testID="user-message"
        style={styles.bubble}
        accessibilityHint="Appui long pour copier le message"
        onLongPress={() => {
          onCopy(content);
        }}
      >
        <Text selectable={false} style={styles.text}>
          {content}
        </Text>
      </Pressable>
      {onResend !== undefined && (
        <View style={styles.unsent}>
          <Text accessibilityLiveRegion="polite" style={styles.unsentText}>
            Non envoyé ·
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Réessayer l’envoi"
            style={styles.resend}
            onPress={onResend}
          >
            <Text style={styles.resendText}>Réessayer</Text>
          </Pressable>
        </View>
      )}
    </>
  );
});

const styles = StyleSheet.create({
  bubble: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    marginHorizontal: spacing[4],
    marginVertical: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderRadius: radii.bubble,
    backgroundColor: colors.userBubble,
  },
  text: {
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    lineHeight: 24,
  },
  unsent: {
    alignSelf: 'flex-end',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    marginRight: spacing[4],
  },
  unsentText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  resend: { minHeight: MIN_TOUCH, justifyContent: 'center' },
  resendText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
});
