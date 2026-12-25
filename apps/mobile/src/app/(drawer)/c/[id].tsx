import * as Clipboard from 'expo-clipboard';
import { useKeepAwake } from 'expo-keep-awake';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import type { DocumentFile } from '@murphy/shared';
import { useDrawerStatus } from 'expo-router/drawer';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '../../../components/BackButton';
import { Composer } from '../../../components/Composer';
import { HandsFreeButton } from '../../../components/HandsFreeButton';
import { MenuButton } from '../../../components/MenuButton';
import { MessageList } from '../../../components/MessageList';
import { ToolsMenu } from '../../../components/ToolsDrawer';
import { uuidParam } from '../../../navigation/params';
import type { LocalPhoto } from '../../../photos/files';
import { useKeyboardShown } from '../../../components/useKeyboardShown';
import { displayTitle, useConversationStore } from '../../../state/conversations';
import { useMessageStore } from '../../../state/messages';
import { useVoiceStore } from '../../../state/voice';
import { useSpeechStore } from '../../../voice/speech';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../../../theme';

/** How long « Copié » stays on screen. */
const COPIED_MS = 1_500;

/** Rendered while a reply arrives: the screen stays on until `done`. */
function KeepAwakeWhileReplying() {
  // A failed release is ignored rather than left as an unhandled rejection.
  useKeepAwake(undefined, { suppressDeactivateWarnings: true });
  return null;
}

function send(
  text: string,
  photos: readonly LocalPhoto[],
  documents: readonly DocumentFile[],
): boolean {
  return useMessageStore.getState().send(text, photos, documents);
}

function stop(): void {
  useMessageStore.getState().stop();
}

function retry(): void {
  void useMessageStore.getState().reload();
}

/**
 * The parameters of the screen: the conversation, and, for a conversation opened from a source of
 * a reply, the message cited (`message`) and the conversation to go back to (`from`). These two
 * come from an address: repeated, they are lists, and they are read with `uuidParam`.
 */
interface ChatParams extends Record<string, string | string[]> {
  id: string;
  message?: string | string[];
  from?: string | string[];
}

/**
 * Opened from a source of another conversation (`from`), Android's back button goes back there,
 * like the header's back button, while the screen is on show. An open menu still closes first:
 * it listens to the button from the moment it opens, after this screen.
 */
function useBackToCitingConversation(from: string | undefined, goBack: () => void): void {
  const focused = useIsFocused();
  useEffect(() => {
    if (from === undefined || !focused) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => {
      subscription.remove();
    };
  }, [from, focused, goBack]);
}

/**
 * A conversation with Murphy: the header (the menu icon, which opens the side menu, and the
 * title), the messages and the input bar. The list, the input bar and each cell subscribe to
 * their own part of the message store. Opened from a source of another conversation, the header
 * shows a back button in place of the menu icon, and the list scrolls to the message cited and
 * shows it out a moment.
 */
export default function ChatScreen() {
  const params = useLocalSearchParams<ChatParams>();
  const { id } = params;
  const citedMessage = uuidParam(params.message);
  const from = uuidParam(params.from);
  const goBack = useCallback(() => {
    if (from !== undefined) router.navigate({ pathname: '/c/[id]', params: { id: from } });
  }, [from]);
  useBackToCitingConversation(from, goBack);
  // The message cited is looked for once the messages of this conversation are shown.
  const shown = useMessageStore((state) => state.conversationId === id && state.loaded);
  const insets = useSafeAreaInsets();
  const keyboardShown = useKeyboardShown();
  const title = useConversationStore((state) =>
    displayTitle(state.conversations.find((conversation) => conversation.id === id)),
  );
  const replying = useMessageStore((state) => state.replying);
  const loaded = useMessageStore((state) => state.loaded);
  const storedError = useMessageStore((state) => state.error);
  const errorKind = useMessageStore((state) => state.errorKind);
  const offline = useConversationStore((state) => state.connectivity === 'offline');
  // Unreachable server: the offline banner says it, and reads the conversation again.
  const error = offline && errorKind === 'offline' ? null : storedError;
  // The server found again, by any call: the messages written without the network leave (#463),
  // the conversation read again first.
  const wasOffline = useRef(offline);
  useEffect(() => {
    const messages = useMessageStore.getState();
    const waiting = Object.values(messages.messages).some((item) => item.waiting !== undefined);
    if (wasOffline.current && !offline && waiting) void messages.reload();
    wasOffline.current = offline;
  }, [offline]);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void useMessageStore.getState().open(id);
    // Le micro suit l'état des services vocaux (#413), relu sans attendre, avec un cache court.
    void useVoiceStore.getState().refresh();
  }, [id]);

  // A running action is read again only while the conversation is on show: not under Réglages,
  // Mémoire or Nouvelle discussion, nor once the screen is gone. Back on it, the count starts
  // again.
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) return undefined;
    useMessageStore.getState().resumeActionWatch('screen');
    return () => {
      useMessageStore.getState().pauseActionWatch('screen');
    };
  }, [focused]);

  // In sight: focused, and the side menu closed. The scene keeps its focus under the open menu,
  // which leads elsewhere: a dictation (#413) and a reading aloud (#414) end there too.
  const drawerClosed = useDrawerStatus() === 'closed';
  const inSight = focused && drawerClosed;

  // Leaving the conversation (another one, another screen, the menu, or the screen gone) stops
  // the reading aloud (#414), and what it said of a failure.
  useEffect(() => {
    if (!inSight) return undefined;
    return () => {
      const speech = useSpeechStore.getState();
      speech.stop();
      speech.clearNotice();
    };
  }, [inSight, id]);

  useEffect(
    () => () => {
      if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const copy = useCallback((content: string) => {
    Clipboard.setStringAsync(content)
      .then(() => {
        if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
        setCopied(true);
        copiedTimer.current = setTimeout(() => {
          setCopied(false);
        }, COPIED_MS);
      })
      .catch(() => {
        // Nothing was copied: « Copié » is not shown.
      });
  }, []);

  return (
    <KeyboardAvoidingView testID="chat-screen" behavior="padding" style={styles.screen}>
      {replying && <KeepAwakeWhileReplying />}
      <View testID="chat-header" style={[styles.header, { paddingTop: insets.top }]}>
        {from === undefined ? (
          <MenuButton />
        ) : (
          <BackButton label="Retour à la discussion" onPress={goBack} />
        )}
        <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
          {title}
        </Text>
        {/* Mains libres (#415), à côté du menu des outils. */}
        <HandsFreeButton conversationId={id} />
        <ToolsMenu />
      </View>

      <View style={styles.list}>
        {/* One list per conversation: its scroll state does not carry over to the next one. */}
        <MessageList key={id} onCopy={copy} citedMessage={shown ? citedMessage : undefined} />
      </View>

      {copied && (
        <Text accessibilityLiveRegion="polite" style={styles.copied}>
          Copié
        </Text>
      )}
      {error !== null && (
        <Text
          testID="chat-error"
          accessibilityLiveRegion="polite"
          numberOfLines={1}
          style={styles.error}
        >
          {error}
        </Text>
      )}
      {!loaded && error !== null && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Réessayer"
          style={styles.retry}
          onPress={retry}
        >
          <Text style={styles.retryText}>Réessayer</Text>
        </Pressable>
      )}
      <View
        testID="composer-area"
        // KeyboardAvoidingView ends the screen at the top edge of the keyboard, which already
        // covers the gesture bar: its margin would leave a gap above the keyboard.
        style={{ paddingBottom: (keyboardShown ? 0 : insets.bottom) + spacing[2] }}
      >
        {/* One input bar per conversation: a draft does not carry over to the next one. */}
        <Composer key={id} replying={replying} focused={inSight} onSend={send} onStop={stop} />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    paddingLeft: spacing[1],
    paddingRight: spacing[4],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  title: {
    flex: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  list: { flex: 1 },
  copied: {
    alignSelf: 'center',
    marginTop: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1],
    borderRadius: radii.control,
    backgroundColor: colors.userBubble,
    color: colors.text,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  error: {
    marginHorizontal: spacing[4],
    marginTop: spacing[2],
    color: colors.danger,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  retry: {
    alignSelf: 'center',
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
