import { memo, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useMarkdown } from 'react-native-marked';

import type { ActivityItem, ChatMessageStatus, ToolActivity } from '../state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';
import { markdownStyles, markdownTheme, replyMarkdown } from './markdown';
import { Murphy, MURPHY_LABELS, type MurphyMood } from './Murphy';
import { ToolBubble } from './ToolBubble';

export interface AssistantMessageProps {
  content: string;
  status: ChatMessageStatus;
  /** What Murphy did during the reply: its tool calls show as bubbles above the text. */
  activity?: readonly ActivityItem[] | undefined;
  /** Called with the raw text on a long press. */
  onCopy: (content: string) => void;
  /** Given for the reply the server can generate again: « Réessayer » shows under it. */
  onRetry?: (() => void) | undefined;
}

/** What a reply that did not end well says after its text, or instead of it. */
function noteOf(content: string, status: ChatMessageStatus): string | null {
  if (status === 'error' && content === '') return "Murphy n'a pas pu répondre.";
  // An error after some text (`internal`) cut the reply too.
  if (status === 'error' || status === 'interrupted') return 'Réponse interrompue.';
  return null;
}

const AVATAR_SIZE = 24;

/** Whether Murphy is waiting for the first text: of a reply, or of a retry (old text shown). */
function isWaiting(content: string, status: ChatMessageStatus): boolean {
  return status === 'retrying' || (status === 'streaming' && content === '');
}

/**
 * Murphy works while a tool runs, thinks until the first text of the reply, then is happy; a
 * reply in error (the model failed or timed out) makes him `oups`.
 */
function moodOf(content: string, status: ChatMessageStatus, working: boolean): MurphyMood {
  if (status === 'error') return 'oups';
  if (working) return 'travaille';
  return isWaiting(content, status) ? 'reflechit' : 'content';
}

function isTool(item: ActivityItem): item is ToolActivity {
  return item.kind === 'tool';
}

/** No bubble: the same empty list for every reply without tools. */
const NO_TOOLS: readonly ToolActivity[] = [];

/**
 * A reply of Murphy: no bubble, the name above, next to the mascot in its mood. The text is
 * Markdown, rendered in the cell itself (`useMarkdown`).
 */
export const AssistantMessage = memo(function AssistantMessage({
  content,
  status,
  activity,
  onCopy,
  onRetry,
}: AssistantMessageProps) {
  // The actions belong to the confirmation card, not to these bubbles.
  const tools = useMemo(() => activity?.filter(isTool) ?? NO_TOOLS, [activity]);
  // One renderer per text: see `replyMarkdown`.
  const markdown = useMemo(() => replyMarkdown(content), [content]);
  const elements = useMarkdown(markdown.text, {
    renderer: markdown.renderer,
    styles: markdownStyles,
    theme: markdownTheme,
    colorScheme: 'dark',
  });
  const note = noteOf(content, status);
  const mood = moodOf(
    content,
    status,
    tools.some((tool) => tool.state === 'running'),
  );
  // While a tool runs, its bubble says what Murphy does: he does not just think.
  const thinking = mood === 'reflechit';

  return (
    <>
      <Pressable
        // Android never drops the accessibility description of an already mounted view: when the
        // wait ends, the cell is unmounted and remounted without its label.
        key={thinking ? 'attente' : 'reponse'}
        testID="assistant-message"
        style={styles.message}
        // « Murphy » is already said: the mood is said only while Murphy thinks, when there is no
        // text yet to read.
        {...(thinking && { accessibilityLabel: MURPHY_LABELS.reflechit })}
        accessibilityHint="Appui long pour copier le message"
        onLongPress={() => {
          if (content !== '') onCopy(content);
        }}
      >
        <View style={styles.header}>
          <Murphy mood={mood} size={AVATAR_SIZE} accessible={false} />
          <Text style={styles.name}>Murphy</Text>
        </View>
        {tools.map((tool) => (
          <ToolBubble key={tool.key} tool={tool} />
        ))}
        {content !== '' && elements}
        {thinking && (
          // The cell already says that Murphy thinks: the dots are for the eye only.
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.secondary}
          >
            …
          </Text>
        )}
        {note !== null && <Text style={styles.secondary}>{note}</Text>}
      </Pressable>
      {onRetry !== undefined && (
        // Outside the cell: a screen reader reaches it on its own.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Réessayer la réponse"
          style={styles.retry}
          onPress={onRetry}
        >
          <Text style={styles.retryText}>Réessayer</Text>
        </Pressable>
      )}
    </>
  );
});

const styles = StyleSheet.create({
  message: { paddingHorizontal: spacing[4], paddingVertical: spacing[2] },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], marginBottom: spacing[1] },
  name: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  secondary: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  retry: {
    alignSelf: 'flex-start',
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    marginLeft: spacing[4],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
