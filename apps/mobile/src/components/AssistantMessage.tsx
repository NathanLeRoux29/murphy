import { memo, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useMarkdown } from 'react-native-marked';

import type { ChatMessageStatus } from '../state/messages';
import { colors, fontFamily, fontSize, radii, spacing } from '../theme';
import { createReplyRenderer, markdownStyles, markdownTheme } from './markdown';

export interface AssistantMessageProps {
  content: string;
  status: ChatMessageStatus;
  /** Called with the raw text on a long press. */
  onCopy: (content: string) => void;
}

/** What an empty reply shows, by status. */
const EMPTY_TEXT: Partial<Record<ChatMessageStatus, string>> = {
  error: "Murphy n'a pas pu répondre.",
  interrupted: 'Réponse interrompue.',
};

const AVATAR_SIZE = 24;

/**
 * A reply of Murphy: no bubble, the name above, and a neutral spot where the mascot will go
 * (task 7). The text is Markdown, rendered in the cell itself (`useMarkdown`).
 */
export const AssistantMessage = memo(function AssistantMessage({
  content,
  status,
  onCopy,
}: AssistantMessageProps) {
  // One renderer per text: see `createReplyRenderer`.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `content` is the reason for a new renderer.
  const renderer = useMemo(() => createReplyRenderer(), [content]);
  const elements = useMarkdown(content, {
    renderer,
    styles: markdownStyles,
    theme: markdownTheme,
    colorScheme: 'dark',
  });
  const emptyText = EMPTY_TEXT[status];

  return (
    <Pressable
      testID="assistant-message"
      style={styles.message}
      accessibilityHint="Appui long pour copier le message"
      onLongPress={() => {
        if (content !== '') onCopy(content);
      }}
    >
      <View style={styles.header}>
        <View testID="murphy-avatar" style={styles.avatar} />
        <Text style={styles.name}>Murphy</Text>
      </View>
      {content !== '' ? (
        elements
      ) : status === 'streaming' ? (
        <Text accessibilityLabel="Murphy écrit…" style={styles.secondary}>
          …
        </Text>
      ) : emptyText !== undefined ? (
        <Text style={styles.secondary}>{emptyText}</Text>
      ) : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  message: { paddingHorizontal: spacing[4], paddingVertical: spacing[2] },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], marginBottom: spacing[1] },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: radii.composer,
    backgroundColor: colors.borderStrong,
  },
  name: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  secondary: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
});
