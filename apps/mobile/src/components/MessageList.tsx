import {
  FlashList,
  useRecyclingState,
  type FlashListRef,
  type ListRenderItem,
} from '@shopify/flash-list';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { memoryLineActions } from '../state/memoryLine';
import { retryableReply, useChatMessage, useMessageStore } from '../state/messages';
import { colors, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { AssistantMessage } from './AssistantMessage';
import { MessageBubble } from './MessageBubble';

/**
 * Within this fraction of a screen of the bottom, new text keeps the view at the bottom; further
 * up, the view stays put and the « tout en bas » button shows.
 */
const AUTOSCROLL_THRESHOLD = 0.2;

/** How long a source stays highlighted after its number is touched, in ms (mockup C). */
const SOURCE_HIGHLIGHT_MS = 1600;

interface MessageRowProps {
  messageKey: string;
  onCopy: (content: string) => void;
}

function retry(): void {
  useMessageStore.getState().retry();
}

/** One cell: it subscribes to its own message, so a delta renders only the streaming cell. */
const MessageRow = memo(function MessageRow({ messageKey, onCopy }: MessageRowProps) {
  const message = useChatMessage(messageKey);
  // Only the last reply can be generated again. During a reply, `retry` itself refuses.
  const retryable = useMessageStore((state) => retryableReply(state) === messageKey);
  const resend = useCallback(() => {
    useMessageStore.getState().resend(messageKey);
  }, [messageKey]);
  // Reset when the cell is recycled for another message: its list of sources starts closed, and
  // no source of another message stays highlighted.
  const [sourcesExpanded, setSourcesExpanded] = useRecyclingState(false, [messageKey]);
  // The source whose number was touched last, highlighted for a moment. A new object at each
  // touch: touching a number again restarts the moment. Its background lies behind its row and
  // never changes the size of the cell: setting it skips the layout of the list.
  const [highlight, setHighlight] = useRecyclingState<{ number: number } | undefined>(undefined, [
    messageKey,
  ]);
  useEffect(() => {
    if (highlight === undefined) return undefined;
    const timer = setTimeout(() => {
      setHighlight(undefined, true);
    }, SOURCE_HIGHLIGHT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [highlight, setHighlight]);
  // « Ce que Murphy a fait » starts closed too in a recycled cell.
  const [stepsExpanded, setStepsExpanded] = useRecyclingState(false, [messageKey]);
  // Drawn once per message, not at each render: what the mascot holds varies from a reply to the
  // next, and a recycled cell draws again.
  const [draw] = useRecyclingState(() => Math.random(), [messageKey]);
  const toggleSteps = useCallback(() => {
    setStepsExpanded(!stepsExpanded);
  }, [stepsExpanded, setStepsExpanded]);
  // Folding the list ends the highlight.
  const toggleSources = useCallback(() => {
    if (sourcesExpanded) setHighlight(undefined, true);
    setSourcesExpanded(!sourcesExpanded);
  }, [sourcesExpanded, setSourcesExpanded, setHighlight]);
  // A number in the text shows its source in the list, without leaving the app.
  const showSource = useCallback(
    (number: number) => {
      setSourcesExpanded(true);
      setHighlight({ number }, true);
    },
    [setSourcesExpanded, setHighlight],
  );
  if (message === undefined) return null;
  return message.role === 'user' ? (
    <MessageBubble
      content={message.content}
      onCopy={onCopy}
      onResend={message.status === 'unsent' ? resend : undefined}
    />
  ) : (
    <AssistantMessage
      content={message.content}
      status={message.status}
      sources={message.sources}
      sourcesExpanded={sourcesExpanded}
      onToggleSources={toggleSources}
      highlightedSource={highlight?.number}
      onShowSource={showSource}
      onCopy={onCopy}
      onRetry={retryable ? retry : undefined}
      activity={message.activity}
      stepsExpanded={stepsExpanded}
      onToggleSteps={toggleSteps}
      draw={draw}
      messageKey={messageKey}
      memory={message.memory}
      memoryActions={memoryLineActions}
    />
  );
});

/** Reused cells keep the same kind of message: no bubble turns into a reply when recycled. */
function itemType(key: string): string {
  return useMessageStore.getState().messages[key]?.role ?? 'assistant';
}

function keyOf(key: string): string {
  return key;
}

/** Whether the user scrolled up past the distance where the view follows the bottom. */
function isAwayFromBottom({ contentOffset, contentSize, layoutMeasurement }: NativeScrollEvent) {
  const distance = contentSize.height - layoutMeasurement.height - contentOffset.y;
  return distance > layoutMeasurement.height * AUTOSCROLL_THRESHOLD;
}

/**
 * The messages of the open conversation, the newest at the bottom. FlashList 2 keeps the view
 * at the bottom as messages and text arrive, unless the user scrolled up: a button then brings
 * the view back down.
 */
export const MessageList = memo(function MessageList({
  onCopy,
}: {
  onCopy: (content: string) => void;
}) {
  // The list renders again only when a message is added or removed, not on each delta.
  const keys = useMessageStore((state) => state.keys);
  const list = useRef<FlashListRef<string>>(null);
  const [away, setAway] = useState(false);
  const renderItem: ListRenderItem<string> = useCallback(
    ({ item }) => <MessageRow messageKey={item} onCopy={onCopy} />,
    [onCopy],
  );
  // Same value, no render: scrolling renders the list only when the button shows or hides.
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    setAway(isAwayFromBottom(event.nativeEvent));
  }, []);
  const toBottom = useCallback(() => {
    list.current?.scrollToEnd({ animated: true });
  }, []);

  return (
    <View style={styles.container}>
      <FlashList
        ref={list}
        testID="message-list"
        data={keys}
        renderItem={renderItem}
        keyExtractor={keyOf}
        getItemType={itemType}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        maintainVisibleContentPosition={{
          startRenderingFromBottom: true,
          autoscrollToBottomThreshold: AUTOSCROLL_THRESHOLD,
        }}
      />
      {away && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Défiler tout en bas"
          style={styles.toBottom}
          onPress={toBottom}
        >
          <Text style={styles.toBottomIcon}>↓</Text>
        </Pressable>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingVertical: spacing[2] },
  toBottom: {
    position: 'absolute',
    bottom: spacing[2],
    alignSelf: 'center',
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  toBottomIcon: { color: colors.textStrong, fontSize: fontSize.title },
});
