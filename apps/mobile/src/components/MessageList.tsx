import {
  FlashList,
  useRecyclingState,
  type FlashListRef,
  type ListRenderItem,
} from '@shopify/flash-list';
import {
  isWebSource,
  type Action,
  type ConversationSource,
  type DocumentFile,
} from '@murphy/shared';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  Animated,
  Pressable,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { photoSource } from '../api/photos';
import { openDocument } from '../documents/open';
import { useSettingsStore } from '../settings/store';
import { actionCardHandlers } from '../state/actionCard';
import { useCitedConversationStore } from '../state/citedConversations';
import { memoryLineActions } from '../state/memoryLine';
import {
  documentsAnswered,
  isLive,
  photosAnswered,
  retryableReply,
  useChatMessage,
  useMessageStore,
  type ActionDecision,
} from '../state/messages';
import { speechReady, useVoiceStore } from '../state/voice';
import { colors, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { useSpeechStore } from '../voice/speech';
import { ArrowDown } from './icons';
import { AssistantMessage } from './AssistantMessage';
import { Icon } from './Icon';
import { MessageBubble } from './MessageBubble';
import { useFade } from './useFade';
import { useReducedMotion } from './useReducedMotion';

/**
 * Within this fraction of a screen of the bottom, new text keeps the view at the bottom; further
 * up, the view stays put and the « tout en bas » button shows.
 */
const AUTOSCROLL_THRESHOLD = 0.2;

/** How long a source stays highlighted after its number is touched, in ms (mockup C). */
const SOURCE_HIGHLIGHT_MS = 1600;

/**
 * The message cited by a reply of another conversation, opened from it: shown for this long, in
 * ms, then faded out in `CITED_FADE_MS` (step 4 mockup, option B).
 */
const CITED_HIGHLIGHT_MS = 1600;
const CITED_FADE_MS = 600;

interface MessageRowProps {
  messageKey: string;
  onCopy: (content: string) => void;
  /** Whether it is the message cited, opened from another conversation: shown out a moment. */
  cited: boolean;
  /** Called once the message cited is no longer shown out. */
  onCitedShown: () => void;
  /**
   * Called when a source number of the message is touched: the list brings its sources into view,
   * once the cell is measured again if `opening` them changes its height.
   */
  onRevealSources: (messageKey: string, opening: boolean) => void;
}

/** Of the decisions being sent, those for `actions`. */
function sendingFor(
  sending: Readonly<Record<string, ActionDecision>>,
  actions: readonly Action[] | undefined,
): Record<string, ActionDecision> {
  const mine: Record<string, ActionDecision> = {};
  for (const { id } of actions ?? []) {
    const decision = sending[id];
    if (decision !== undefined) mine[id] = decision;
  }
  return mine;
}

function retry(): void {
  useMessageStore.getState().retry();
}

function openCitedConversation(source: ConversationSource): void {
  void useCitedConversationStore.getState().open(source);
}

/**
 * Behind the message cited, opened from another conversation: a background that fades in, stays
 * `CITED_HIGHLIGHT_MS`, then fades out (at once when the system asks for fewer animations), and
 * calls `onDone` once gone, or once unmounted before. Laid over the whole cell, it never changes
 * its size.
 */
function CitedHighlight({ messageKey, onDone }: { messageKey: string; onDone: () => void }) {
  const reduceMotion = useReducedMotion();
  const [shown, setShown] = useState(true);
  const opacity = useFade(shown, reduceMotion, CITED_FADE_MS);
  useEffect(() => {
    // Both at once: the end does not wait for a render after the fade starts.
    const fade = setTimeout(() => {
      setShown(false);
    }, CITED_HIGHLIGHT_MS);
    const end = setTimeout(onDone, CITED_HIGHLIGHT_MS + CITED_FADE_MS);
    return () => {
      clearTimeout(fade);
      clearTimeout(end);
      // Unmounted before its end (its cell recycled): the message counts as shown, and the cell
      // that shows it again later does not show it out a second time.
      onDone();
    };
  }, [onDone]);
  return (
    <Animated.View
      testID={`message-highlight-${messageKey}`}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.citedHighlight, { opacity }]}
    />
  );
}

/** One cell: it subscribes to its own message, so a delta renders only the streaming cell. */
const MessageRow = memo(function MessageRow({
  messageKey,
  onCopy,
  cited,
  onCitedShown,
  onRevealSources,
}: MessageRowProps) {
  const message = useChatMessage(messageKey);
  const deletedConversations = useCitedConversationStore((state) => state.deleted);
  // Opening another conversation would stop the reply under way: its cited conversations wait for
  // its end. Only the cells that cite one render again when a reply starts or ends.
  const citesConversation = message?.sources?.some((source) => !isWebSource(source)) ?? false;
  const conversationsDisabled = useMessageStore((state) => citesConversation && state.replying);
  // Only the last reply can be generated again. During a reply, `retry` itself refuses.
  const retryable = useMessageStore((state) => retryableReply(state) === messageKey);
  // The decisions being sent for its actions only: the other cells do not render again.
  const sendingActions = useMessageStore(
    useShallow((state) => sendingFor(state.sendingActions, message?.actions)),
  );
  const resend = useCallback(() => {
    useMessageStore.getState().resend(messageKey);
  }, [messageKey]);
  const cancel = useCallback(() => {
    useMessageStore.getState().cancelWaiting(messageKey);
  }, [messageKey]);
  // The speaker of a finished reply (#414), when the server's voice is ready: reads the reply as
  // it stands, or stops it. One reading at a time in the app.
  const speechOn = useVoiceStore(speechReady);
  const reading = useSpeechStore((state) => state.reading === messageKey);
  const finished =
    message?.role === 'assistant' && message.status === 'complete' && message.content.trim() !== '';
  const toggleReading = useCallback(() => {
    const speech = useSpeechStore.getState();
    if (speech.reading === messageKey) {
      speech.stop();
      return;
    }
    const content = useMessageStore.getState().messages[messageKey]?.content;
    if (content !== undefined) speech.read(messageKey, content);
  }, [messageKey]);
  const speech = useMemo(
    () => (speechOn && finished ? { reading, onToggle: toggleReading } : undefined),
    [speechOn, finished, reading, toggleReading],
  );
  // The photos of the message the reply answers: a number, so the cell renders again only when
  // it changes. Read while the reply is coming only: the line « regarde ta photo » shows then.
  const photoCount = useMessageStore((state) =>
    isLive(state.messages[messageKey]?.status) ? photosAnswered(state, messageKey) : 0,
  );
  // The documents too: the line « lit ton document » takes the place of the photos'.
  const documentCount = useMessageStore((state) =>
    isLive(state.messages[messageKey]?.status) ? documentsAnswered(state, messageKey) : 0,
  );
  // Loaded with the settings of now. Built again only when they or the photos change, not when
  // the same photos are read again from the server: nothing is loaded again. An empty list is no
  // photo (`''` would split into one empty id).
  const settings = useSettingsStore((state) => state.settings);
  const photoIds = message?.photos?.map(({ id }) => id).join(' ') ?? '';
  const serverPhotos = useMemo(
    () =>
      settings == null || photoIds === ''
        ? undefined
        : photoIds.split(' ').map((id) => photoSource(settings, id)),
    [settings, photoIds],
  );
  // A message sent here shows its photos from the phone until the server's copies are read:
  // nothing to load, and the same photos while they are sent, refused or received.
  const localPhotos = message?.localPhotos;
  const photos = localPhotos ?? serverPhotos;
  // A document touched is downloaded with the settings of now, then opened by an app of the phone.
  const openWithSettings = useMemo(
    () =>
      settings == null ? undefined : (document: DocumentFile) => openDocument(settings, document),
    [settings],
  );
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
  // From the current value, not the one of the last render: two touches before the next render
  // count as two. Folding the list ends the highlight; a list opened by its pill has none.
  const toggleSources = useCallback(() => {
    setHighlight(undefined, true);
    setSourcesExpanded((expanded) => !expanded);
  }, [setSourcesExpanded, setHighlight]);
  // A number in the text shows its source in the list, without leaving the app, and brings the
  // list into view. Whether it opens is read from the current value, not the rendered one: the
  // callback stays the same when the pill opens the list, and the text is not rendered again.
  // The setter of `useRecyclingState` runs the update at once.
  const showSource = useCallback(
    (number: number) => {
      let opening = false;
      setSourcesExpanded((expanded) => {
        opening = !expanded;
        return true;
      });
      onRevealSources(messageKey, opening);
      setHighlight({ number }, true);
    },
    [onRevealSources, messageKey, setSourcesExpanded, setHighlight],
  );
  if (message === undefined) return null;
  const content =
    message.role === 'user' ? (
      <MessageBubble
        content={message.content}
        onCopy={onCopy}
        onResend={message.status === 'unsent' && message.waiting === undefined ? resend : undefined}
        onCancel={message.waiting === undefined ? undefined : cancel}
        photos={photos}
        documents={message.documents}
        onOpenDocument={openWithSettings}
        sending={message.status === 'sending'}
        messageKey={message.key}
      />
    ) : (
      <AssistantMessage
        content={message.content}
        status={message.status}
        sources={message.sources}
        onOpenConversation={openCitedConversation}
        deletedConversations={deletedConversations}
        conversationsDisabled={conversationsDisabled}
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
        actions={message.actions}
        actionHandlers={actionCardHandlers}
        sendingActions={sendingActions}
        photoCount={photoCount}
        speech={speech}
        documentCount={documentCount}
      />
    );
  return (
    <>
      {/* First, so that it lies behind the message. */}
      {cited && <CitedHighlight messageKey={messageKey} onDone={onCitedShown} />}
      {content}
    </>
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
 * Once the messages are shown, scrolls to the message cited (to the middle of the list, at once
 * when the system asks for fewer animations) and gives its key, to show it out; once only per
 * message cited. A message no longer in the conversation is not looked for again: the
 * conversation simply stays open. `null` while there is nothing to show out.
 */
function useCitedMessage(
  list: RefObject<FlashListRef<string> | null>,
  keys: readonly string[],
  citedMessage: string | undefined,
): [string | null, () => void] {
  const reduceMotion = useReducedMotion();
  const [shownOut, setShownOut] = useState<string | null>(null);
  // Set while rendering, as React advises for a state that follows a prop: no render in between.
  const [handled, setHandled] = useState<string | undefined>(undefined);
  if (citedMessage !== undefined && citedMessage !== handled) {
    setHandled(citedMessage);
    if (keys.includes(citedMessage)) setShownOut(citedMessage);
  }
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    if (shownOut === null || scrolledTo.current === shownOut) return;
    scrolledTo.current = shownOut;
    const index = keys.indexOf(shownOut);
    void list.current?.scrollToIndex({ index, animated: !reduceMotion, viewPosition: 0.5 });
  }, [list, keys, shownOut, reduceMotion]);
  const done = useCallback(() => {
    setShownOut(null);
  }, []);
  return [shownOut, done];
}

/**
 * Brings the list of sources of a reply into view when a number of its text is touched and the
 * list lies under the screen: the bottom of the cell, where the list ends, comes to the bottom of
 * the screen. A list already open is brought at once; a list opening changes the height of the
 * cell, so it is brought once FlashList has measured the cell again and committed its layout
 * (`onCommitLayoutEffect`), never from its former height. The number touched is on the screen:
 * the list, under it, can only be lower.
 */
function useRevealSources(
  list: RefObject<FlashListRef<string> | null>,
): [(messageKey: string, opening: boolean) => void, () => boolean] {
  const reduceMotion = useReducedMotion();
  // The reply whose list is opening, until its cell is measured again.
  const opening = useRef<string | null>(null);
  const reveal = useCallback(
    (messageKey: string) => {
      const current = list.current;
      if (current === null) return;
      const index = useMessageStore.getState().keys.indexOf(messageKey);
      const layout = current.getLayout(index);
      if (layout === undefined) return;
      const cellBottom = current.getFirstItemOffset() + layout.y + layout.height;
      const screenBottom = current.getAbsoluteLastScrollOffset() + current.getWindowSize().height;
      if (cellBottom <= screenBottom) return;
      void current.scrollToIndex({ index, animated: !reduceMotion, viewPosition: 1 });
    },
    [list, reduceMotion],
  );
  const revealSources = useCallback(
    (messageKey: string, isOpening: boolean) => {
      if (isOpening) {
        opening.current = messageKey;
      } else {
        reveal(messageKey);
      }
    },
    [reveal],
  );
  /** Whether it brought a list of sources into view: the layout then needs nothing else. */
  const onCommitLayout = useCallback(() => {
    const messageKey = opening.current;
    if (messageKey === null) return false;
    opening.current = null;
    reveal(messageKey);
    return true;
  }, [reveal]);
  return [revealSources, onCommitLayout];
}

/**
 * Keeps the view at the bottom when the last message grows — a card that arrives under a reply,
 * all at once — while the view was at the bottom. FlashList follows the bottom alone only when
 * the content grows by less than `AUTOSCROLL_THRESHOLD` of a screen, and only away from a
 * scroll by 100 ms: a card of half a screen, or one that lands just after the text, is left
 * under the screen. A new message is not a growth (FlashList follows it), nor is the first
 * measure of a cell. It is told whether the user scrolled up at each scroll, and called at each
 * layout FlashList commits, `skip` when something else already places the view.
 */
function useFollowBottom(
  list: RefObject<FlashListRef<string> | null>,
): [(isAway: boolean) => void, (skip: boolean) => void] {
  const away = useRef(false);
  const lastCell = useRef<{ key: string; height: number } | null>(null);
  const scrolled = useCallback((isAway: boolean) => {
    away.current = isAway;
  }, []);
  const follow = useCallback(
    (skip: boolean) => {
      const current = list.current;
      if (current === null) return;
      const { keys } = useMessageStore.getState();
      const index = keys.length - 1;
      const key = keys[index];
      const layout = key === undefined ? undefined : current.getLayout(index);
      if (key === undefined || layout === undefined) return;
      const before = lastCell.current;
      lastCell.current = { key, height: layout.height };
      if (skip || away.current || before?.key !== key || layout.height <= before.height) return;
      current.scrollToEnd({ animated: true });
    },
    [list],
  );
  return [scrolled, follow];
}

/**
 * The messages of the open conversation, the newest at the bottom. FlashList 2 keeps the view
 * at the bottom as messages and text arrive, unless the user scrolled up: a button then brings
 * the view back down. `citedMessage`, given once the messages of the conversation are shown, is
 * the message a reply of another conversation cited: the list scrolls to it and shows it out.
 */
export const MessageList = memo(function MessageList({
  onCopy,
  citedMessage,
}: {
  onCopy: (content: string) => void;
  citedMessage?: string | undefined;
}) {
  // The list renders again only when a message is added or removed, not on each delta.
  const keys = useMessageStore((state) => state.keys);
  const list = useRef<FlashListRef<string>>(null);
  const [away, setAway] = useState(false);
  const [shownOut, onCitedShown] = useCitedMessage(list, keys, citedMessage);
  const [revealSources, onRevealCommit] = useRevealSources(list);
  const [scrolledAway, followBottom] = useFollowBottom(list);
  // A list of sources brought into view, or a message cited being shown out, keeps its place.
  const onCommitLayout = useCallback(() => {
    const revealed = onRevealCommit();
    followBottom(revealed || shownOut !== null);
  }, [onRevealCommit, followBottom, shownOut]);
  // Only the cell shown out, and the one it leaves, render again: the others keep their props.
  const renderItem: ListRenderItem<string> = useCallback(
    ({ item }) => (
      <MessageRow
        messageKey={item}
        onCopy={onCopy}
        cited={item === shownOut}
        onCitedShown={onCitedShown}
        onRevealSources={revealSources}
      />
    ),
    [onCopy, shownOut, onCitedShown, revealSources],
  );
  // Same value, no render: scrolling renders the list only when the button shows or hides.
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const isAway = isAwayFromBottom(event.nativeEvent);
      scrolledAway(isAway);
      setAway(isAway);
    },
    [scrolledAway],
  );
  const toBottom = useCallback(() => {
    list.current?.scrollToEnd({ animated: true });
  }, []);

  return (
    <View style={styles.container}>
      <FlashList
        ref={list}
        testID="message-list"
        data={keys}
        extraData={shownOut}
        renderItem={renderItem}
        keyExtractor={keyOf}
        getItemType={itemType}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        onCommitLayoutEffect={onCommitLayout}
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
          <Icon
            icon={ArrowDown}
            size={iconSize.medium}
            color={colors.textStrong}
            testID="to-bottom-icon"
          />
        </Pressable>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingVertical: spacing[2] },
  /** Over the whole cell, behind the message, with a small margin on the sides. */
  citedHighlight: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: spacing[2],
    right: spacing[2],
    borderRadius: radii.control,
    backgroundColor: colors.accentDim,
  },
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
});
