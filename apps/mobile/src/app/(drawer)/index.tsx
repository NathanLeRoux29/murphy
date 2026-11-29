import { createMessageRequestSchema } from '@murphy/shared';
import { router, useNavigation } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Composer } from '../../components/Composer';
import { MenuButton } from '../../components/MenuButton';
import { MessageBubble } from '../../components/MessageBubble';
import { Murphy } from '../../components/Murphy';
import { useKeyboardShown } from '../../components/useKeyboardShown';
import { useConversationStore, type ActionResult } from '../../state/conversations';
import { useMessageStore } from '../../state/messages';
import { colors, fontFamily, fontSize, spacing } from '../../theme';

/** The mascot, large: the screen has nothing else to show yet. */
const MASCOT_SIZE = 96;

/** A failed creation: its French message, and the failure behind it. */
type FailedCreation = Extract<ActionResult<unknown>, { ok: false }>;

/**
 * The first message, before its conversation exists: `sending` while the conversation is being
 * created, `unsent` when the creation failed.
 */
type FirstMessage =
  { text: string; status: 'sending' } | { text: string; status: 'unsent'; failed: FailedCreation };

function stop(): void {
  // No reply comes on this screen: the input bar never shows its stop button here.
}

function ignoreCopy(): void {
  // Copying belongs to the conversation, once the message is in it.
}

/**
 * At the opening of the app, the most recent conversation is opened, when there is one. This runs
 * when the screen mounts, and the menu keeps it mounted afterwards. Only an app opened on this
 * screen mounts it in focus: reached later (a link opened the app on a conversation, then the
 * menu's « Nouvelle discussion », or a conversation deleted), it is rendered before it is focused,
 * and stays. Nothing is done either once the screen was left or a first message started.
 */
function useOpenMostRecentAtLaunch(started: { readonly current: boolean }): void {
  const navigation = useNavigation();
  useEffect(() => {
    if (!navigation.isFocused()) return;
    let current = true;
    // Shared with the read the root layout starts at launch: the list is read only once.
    void useConversationStore
      .getState()
      .refreshList()
      .then((listed) => {
        const [mostRecent] = listed.ok ? listed.value : [];
        if (!current || started.current || !navigation.isFocused() || mostRecent === undefined)
          return;
        router.replace({ pathname: '/c/[id]', params: { id: mostRecent.id } });
      });
    return () => {
      current = false;
    };
  }, [navigation, started]);
}

/**
 * « Nouvelle discussion » (spec §3.3): the mascot, « Salut, moi c'est Murphy. », « De quoi
 * veux-tu parler ? » and the input bar. Opening it calls nothing on the server: the conversation
 * is created only by the first send, which then sends the message through the message store and
 * opens the conversation. The menu keeps this screen mounted: a draft stays until it is sent.
 */
export default function NewConversationScreen() {
  const insets = useSafeAreaInsets();
  const keyboardShown = useKeyboardShown();
  const offline = useConversationStore((state) => state.connectivity === 'offline');
  const [first, setFirst] = useState<FirstMessage | null>(null);
  // One creation at a time: a second press while the first one is under way does nothing.
  const creating = useRef(false);
  // Once a first message started, the opening no longer leads to another conversation.
  const started = useRef(false);

  useOpenMostRecentAtLaunch(started);

  /**
   * Creates the conversation, then sends `text` to it through the message store (its stream
   * starts before the conversation is on screen, so no event is lost), then opens it. A failed
   * creation leaves the message unsent here; the store answers the failure like any other call
   * (Réglages for a refused code, the banner for an unreachable server). Returns `false`, doing
   * nothing, while a creation is under way.
   */
  const begin = useCallback((text: string): boolean => {
    if (creating.current) return false;
    creating.current = true;
    started.current = true;
    setFirst({ text, status: 'sending' });
    void useConversationStore
      .getState()
      .create()
      .then((created) => {
        creating.current = false;
        if (!created.ok) {
          setFirst({ text, status: 'unsent', failed: created });
          return;
        }
        useMessageStore.getState().sendFirst(created.value.id, text);
        setFirst(null);
        router.navigate({ pathname: '/c/[id]', params: { id: created.value.id } });
      });
    return true;
  }, []);

  const send = useCallback(
    (content: string): boolean => {
      const parsed = createMessageRequestSchema.safeParse({ content });
      // A new message replaces the one that could not be sent.
      return parsed.success && begin(parsed.data.content);
    },
    [begin],
  );

  // Unreachable server: the offline banner says it.
  const error =
    first?.status !== 'unsent' || (offline && first.failed.failure?.kind === 'offline')
      ? null
      : first.failed.message;

  return (
    <KeyboardAvoidingView testID="home-screen" behavior="padding" style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <MenuButton />
      </View>

      <View style={styles.welcome}>
        <Murphy mood="content" size={MASCOT_SIZE} />
        <Text accessibilityRole="header" style={styles.greeting}>
          Salut, moi c’est Murphy.
        </Text>
        <Text style={styles.question}>De quoi veux-tu parler ?</Text>
      </View>

      {first !== null && (
        <MessageBubble
          content={first.text}
          onCopy={ignoreCopy}
          onResend={
            first.status === 'unsent'
              ? () => {
                  begin(first.text);
                }
              : undefined
          }
        />
      )}
      {error !== null && (
        <Text accessibilityLiveRegion="polite" numberOfLines={1} style={styles.error}>
          {error}
        </Text>
      )}
      <View
        // As on the chat screen: the keyboard already covers the gesture bar.
        style={{ paddingBottom: (keyboardShown ? 0 : insets.bottom) + spacing[2] }}
      >
        <Composer replying={false} onSend={send} onStop={stop} />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', paddingLeft: spacing[1] },
  welcome: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[6],
  },
  greeting: {
    color: colors.textStrong,
    fontFamily: fontFamily.extraBold,
    fontSize: fontSize.title,
    textAlign: 'center',
  },
  question: {
    color: colors.textSecondary,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  error: {
    marginHorizontal: spacing[4],
    marginTop: spacing[2],
    color: colors.danger,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
});
