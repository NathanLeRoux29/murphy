import type { Source } from '@murphy/shared';
import { memo, useCallback, useMemo } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from 'react-native';
import { useMarkdown } from 'react-native-marked';

import type { ChatMessageStatus } from '../state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';
import { CitedSources } from './CitedSources';
import { markdownStyles, markdownTheme, replyMarkdown } from './markdown';
import { Murphy, MURPHY_LABELS, type MurphyMood } from './Murphy';

export interface AssistantMessageProps {
  /** The text, its citations numbered as `sources` numbers them. */
  content: string;
  status: ChatMessageStatus;
  /** The sources the text cites, numbered 1, 2, 3…: the pill under the reply shows them. */
  sources?: readonly Source[] | undefined;
  /**
   * Whether the list of the sources shows. Held by the list's cell (`useRecyclingState`), so that
   * a recycled cell does not keep the list of another message open.
   */
  sourcesExpanded?: boolean | undefined;
  /** Called when the pill is touched: shows or hides the list of the sources. */
  onToggleSources?: (() => void) | undefined;
  /**
   * The source whose number was touched in the text, highlighted in the list for a moment. Held by
   * the list's cell, like `sourcesExpanded`.
   */
  highlightedSource?: number | undefined;
  /** Called with the number of a source touched in the text: shows it in the list. */
  onShowSource?: ((number: number) => void) | undefined;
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
 * Murphy thinks until the first text of the reply, then is happy; a reply in error (the model
 * failed or timed out) makes him `oups`.
 */
function moodOf(content: string, status: ChatMessageStatus): MurphyMood {
  if (status === 'error') return 'oups';
  return isWaiting(content, status) ? 'reflechit' : 'content';
}

const NO_SOURCES: readonly Source[] = [];

function ignore(): void {
  // No list to show or hide: the pill and the numbers do nothing.
}

/** The accessibility action that shows source n: the name it goes by, and what it says. */
function sourceAction({ number }: Source): AccessibilityActionInfo {
  return { name: `source-${String(number)}`, label: `Afficher la source ${String(number)}` };
}

/** The number of the source an action shows, if it is one of them. */
function actionSource(actionName: string): number | undefined {
  const match = /^source-(\d+)$/.exec(actionName);
  return match === null ? undefined : Number(match[1]);
}

/**
 * A reply of Murphy: no bubble, the name above, next to the mascot in its mood. The text is
 * Markdown, rendered in the cell itself (`useMarkdown`), each citation as a purple source number.
 * Under it, the pill of the sources it cites, which shows or hides their list: touching a number
 * shows the list and highlights its source.
 */
export const AssistantMessage = memo(function AssistantMessage({
  content,
  status,
  sources = NO_SOURCES,
  sourcesExpanded = false,
  onToggleSources = ignore,
  highlightedSource,
  onShowSource = ignore,
  onCopy,
  onRetry,
}: AssistantMessageProps) {
  const copy = useCallback(() => {
    if (content !== '') onCopy(content);
  }, [content, onCopy]);
  // One renderer per text: see `replyMarkdown`.
  const markdown = useMemo(
    () => replyMarkdown(content, sources, onShowSource, copy),
    [content, sources, onShowSource, copy],
  );
  // The cell is one element for screen readers, which do not reach the numbers in it: it shows
  // each source through an action of its own.
  const sourceActions = useMemo(
    () => (sources.length > 0 ? sources.map(sourceAction) : undefined),
    [sources],
  );
  const onAccessibilityAction = useCallback(
    ({ nativeEvent }: AccessibilityActionEvent) => {
      const number = actionSource(nativeEvent.actionName);
      if (number !== undefined) onShowSource(number);
    },
    [onShowSource],
  );
  const elements = useMarkdown(markdown.text, {
    renderer: markdown.renderer,
    styles: markdownStyles,
    theme: markdownTheme,
    colorScheme: 'dark',
  });
  const note = noteOf(content, status);
  const mood = moodOf(content, status);
  const waiting = isWaiting(content, status);

  return (
    <>
      <Pressable
        // Android never drops the accessibility description of an already mounted view: when the
        // wait ends, the cell is unmounted and remounted without its label.
        key={waiting ? 'attente' : 'reponse'}
        testID="assistant-message"
        style={styles.message}
        // « Murphy » is already said: the mood is said only while Murphy thinks, when there is no
        // text yet to read.
        {...(mood === 'reflechit' && { accessibilityLabel: MURPHY_LABELS.reflechit })}
        accessibilityHint="Appui long pour copier le message"
        accessibilityActions={sourceActions}
        onAccessibilityAction={onAccessibilityAction}
        onLongPress={copy}
      >
        <View style={styles.header}>
          <Murphy mood={mood} size={AVATAR_SIZE} accessible={false} />
          <Text style={styles.name}>Murphy</Text>
        </View>
        {content !== '' && elements}
        {waiting && (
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
      {/* Outside the cell, like « Réessayer »: a screen reader reaches the pill and each source. */}
      <CitedSources
        sources={sources}
        expanded={sourcesExpanded}
        highlighted={highlightedSource}
        onToggle={onToggleSources}
      />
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
