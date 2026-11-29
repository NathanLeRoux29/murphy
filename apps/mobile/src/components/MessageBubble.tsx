import { memo } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, fontFamily, fontSize, radii, spacing } from '../theme';

export interface MessageBubbleProps {
  content: string;
  /** Called with the text on a long press. */
  onCopy: (content: string) => void;
}

/** A message of the user: a bubble on the right, its text as typed (no Markdown). */
export const MessageBubble = memo(function MessageBubble({ content, onCopy }: MessageBubbleProps) {
  return (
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
});
