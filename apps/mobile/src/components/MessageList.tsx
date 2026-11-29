import { FlashList, type ListRenderItem } from '@shopify/flash-list';
import { memo, useCallback } from 'react';
import { StyleSheet } from 'react-native';

import { useChatMessage, useMessageStore } from '../state/messages';
import { spacing } from '../theme';
import { AssistantMessage } from './AssistantMessage';
import { MessageBubble } from './MessageBubble';

interface MessageRowProps {
  messageKey: string;
  onCopy: (content: string) => void;
}

/** One cell: it subscribes to its own message, so a delta renders only the streaming cell. */
const MessageRow = memo(function MessageRow({ messageKey, onCopy }: MessageRowProps) {
  const message = useChatMessage(messageKey);
  const resend = useCallback(() => {
    useMessageStore.getState().resend(messageKey);
  }, [messageKey]);
  if (message === undefined) return null;
  return message.role === 'user' ? (
    <MessageBubble
      content={message.content}
      onCopy={onCopy}
      onResend={message.status === 'unsent' ? resend : undefined}
    />
  ) : (
    <AssistantMessage content={message.content} status={message.status} onCopy={onCopy} />
  );
});

/** Reused cells keep the same kind of message: no bubble turns into a reply when recycled. */
function itemType(key: string): string {
  return useMessageStore.getState().messages[key]?.role ?? 'assistant';
}

function keyOf(key: string): string {
  return key;
}

/**
 * The messages of the open conversation, the newest at the bottom. FlashList 2 keeps the view
 * at the bottom as messages and text arrive, unless the user scrolled up.
 */
export const MessageList = memo(function MessageList({
  onCopy,
}: {
  onCopy: (content: string) => void;
}) {
  // The list renders again only when a message is added or removed, not on each delta.
  const keys = useMessageStore((state) => state.keys);
  const renderItem: ListRenderItem<string> = useCallback(
    ({ item }) => <MessageRow messageKey={item} onCopy={onCopy} />,
    [onCopy],
  );

  return (
    <FlashList
      data={keys}
      renderItem={renderItem}
      keyExtractor={keyOf}
      getItemType={itemType}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      maintainVisibleContentPosition={{
        startRenderingFromBottom: true,
        // Within a fifth of a screen of the bottom, new text keeps the view at the bottom.
        autoscrollToBottomThreshold: 0.2,
      }}
    />
  );
});

const styles = StyleSheet.create({
  content: { paddingVertical: spacing[2] },
});
