import {
  router,
  useFocusEffect,
  useIsFocused,
  useNavigation,
  type NavigationState,
} from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Composer } from '../../components/Composer';
import { MenuButton } from '../../components/MenuButton';
import { MessageBubble } from '../../components/MessageBubble';
import { Murphy } from '../../components/Murphy';
import { useKeyboardShown } from '../../components/useKeyboardShown';
import type { LocalPhoto } from '../../photos/files';
import { loadCachedGreetings } from '../../greetings/cache';
import { refreshGreetings } from '../../greetings/refresh';
import {
  INTRO_GREETING,
  momentOf,
  personalizedOf,
  pickGreeting,
  type Greeting,
} from '../../format/greetings';
import { useConversationStore, type ActionResult } from '../../state/conversations';
import { messageContent } from '../../state/messageContent';
import { useMessageStore } from '../../state/messages';
import { colors, fontFamily, fontSize, spacing } from '../../theme';

/** The mascot, large: the screen has nothing else to show yet. */
const MASCOT_SIZE = 96;

/** A failed creation: its French message, and the failure behind it. */
type FailedCreation = Extract<ActionResult<unknown>, { ok: false }>;

/**
 * The first message, before it reaches a conversation, with its photos: `sending` while the
 * conversation is being created; `unsent` when the creation failed (`failed`, cleared once the
 * screen is left), or when the user left the screen meanwhile (`conversationId`, the conversation
 * created for it).
 */
type FirstMessage = { text: string; photos: readonly LocalPhoto[] } & (
  | { status: 'sending' }
  | { status: 'unsent'; conversationId: string | null; failed: FailedCreation | null }
);

function stop(): void {
  // No reply comes on this screen: the input bar never shows its stop button here.
}

function ignoreCopy(): void {
  // Copying belongs to the conversation, once the message is in it.
}

/** Whether the menu has shown nothing but this screen so far: no conversation was opened. */
function onlyThisScreenShown(state: NavigationState | undefined): boolean {
  return state?.routes.every((route) => route.name === 'index') ?? false;
}

/**
 * The opening rule: an app opened on this screen goes to the most recent conversation, when there
 * is one, as soon as the list has been read once (at launch, after the first save of Réglages,
 * after a refused code is fixed, after the offline banner's « Réessayer »), while the screen is in
 * view. It applies only while the menu has shown no conversation. This relies on the menu of
 * expo-router 58.0.33, whose state holds only the screens reached so far (screens are lazy): a
 * link that opens the app on a conversation, or a visit to a conversation, puts it in the state
 * for good, while Réglages, opened over the menu, do not. The rule is disarmed for good once it
 * applied, or once the user started typing. Returns `disarm`.
 */
function useOpeningRule(): () => void {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const armed = useRef(true);
  const listRead = useConversationStore((state) => state.loaded);
  const mostRecentId = useConversationStore((state) => state.conversations[0]?.id);

  useEffect(() => {
    if (!armed.current || !focused || !listRead) return;
    if (!onlyThisScreenShown(navigation.getState())) return;
    armed.current = false;
    if (mostRecentId !== undefined) {
      router.replace({ pathname: '/c/[id]', params: { id: mostRecentId } });
    }
  }, [focused, listRead, mostRecentId, navigation]);

  return useCallback(() => {
    armed.current = false;
  }, []);
}

/** What the screen shows while waiting: the greeting phrase, and whether it is night. */
interface Welcome {
  greeting: Greeting;
  night: boolean;
}

/**
 * The welcome of a visit: a phrase drawn at once, without waiting for anything — from the
 * moment's list (joined by the weekend's by day) plus the personalized phrases of the phone's
 * cache, when they are today's and of the current moment. Without any conversation yet, Murphy
 * introduces itself instead. At night, the mascot sleeps, whatever the phrase says.
 */
function drawWelcome(): Welcome {
  const now = new Date();
  const hasConversations = useConversationStore.getState().conversations.length > 0;
  const personalized = hasConversations ? personalizedOf(loadCachedGreetings(), now) : [];
  return {
    greeting: hasConversations ? pickGreeting({ now, personalized }) : INTRO_GREETING,
    night: momentOf(now) === 'night',
  };
}

/**
 * « Nouvelle discussion » (spec §3.3): the mascot, a greeting phrase (the introduction « Salut,
 * moi c'est Murphy. » until the first conversation exists), « De quoi veux-tu parler ? » and the
 * input bar. The phrase is drawn once per visit: it does not change while the screen is in view,
 * and a new draw happens on each return. Opening it creates no conversation: the conversation is
 * created only by the first send, which then sends the message through the message store and
 * opens the conversation. The one server call is the background read of the personalized phrases
 * (`refreshGreetings`), for the next visit only. The menu keeps this screen mounted: a draft
 * stays until it is sent, and so does a message not sent, with « Réessayer ».
 */
export default function NewConversationScreen() {
  const insets = useSafeAreaInsets();
  const keyboardShown = useKeyboardShown();
  const offline = useConversationStore((state) => state.connectivity === 'offline');
  const [first, setFirst] = useState<FirstMessage | null>(null);
  // One creation at a time: a second press while the first one is under way does nothing.
  const creating = useRef(false);
  // Counts the times the screen was left (another screen, Réglages over it): a creation that ends
  // after it does not bring the user back.
  const leaves = useRef(0);
  const disarmOpeningRule = useOpeningRule();
  // The initializer draws for the visit at hand: the first focus must not draw again.
  const drewThisVisit = useRef(true);
  const [welcome, setWelcome] = useState(drawWelcome);
  // One draw per visit: on each return to the screen, and never while it is in view.
  useFocusEffect(
    useCallback(() => {
      if (drewThisVisit.current) {
        drewThisVisit.current = false;
        return;
      }
      setWelcome(drawWelcome());
    }, []),
  );

  /**
   * On each visit, the personalized phrases are read again in the background, for the next one:
   * the phrase on screen is already drawn and nothing here can change it — no failure shows
   * either, not even the offline banner.
   */
  useFocusEffect(
    useCallback(() => {
      void refreshGreetings();
    }, []),
  );

  useFocusEffect(
    useCallback(
      () => () => {
        leaves.current += 1;
        // The error was about that visit; the message itself stays, with « Réessayer ».
        setFirst((current) =>
          current?.status === 'unsent' ? { ...current, failed: null } : current,
        );
      },
      [],
    ),
  );

  /**
   * Sends `text` and its photos to the conversation just created through the message store (its
   * stream starts before the conversation is on screen, so no event is lost), then opens it.
   */
  const deliver = useCallback(
    (conversationId: string, text: string, photos: readonly LocalPhoto[]) => {
      useMessageStore.getState().sendFirst(conversationId, text, photos);
      setFirst(null);
      router.navigate({ pathname: '/c/[id]', params: { id: conversationId } });
    },
    [],
  );

  /**
   * Creates the conversation, then delivers `text`. A failed creation leaves the message unsent
   * here; the store answers the failure like any other call (Réglages for a refused code, the
   * banner for an unreachable server). If the user left the screen meanwhile, nothing is sent and
   * nobody is brought back: the message waits here, unsent, for that conversation. Returns
   * `false`, doing nothing, while a creation is under way.
   */
  const begin = useCallback(
    (text: string, photos: readonly LocalPhoto[]): boolean => {
      if (creating.current) return false;
      creating.current = true;
      const leavesAtStart = leaves.current;
      setFirst({ text, photos, status: 'sending' });
      void useConversationStore
        .getState()
        .create()
        .then((created) => {
          creating.current = false;
          if (!created.ok) {
            setFirst({ text, photos, status: 'unsent', conversationId: null, failed: created });
          } else if (leaves.current !== leavesAtStart) {
            setFirst({
              text,
              photos,
              status: 'unsent',
              conversationId: created.value.id,
              failed: null,
            });
          } else {
            deliver(created.value.id, text, photos);
          }
        });
      return true;
    },
    [deliver],
  );

  const send = useCallback(
    (content: string, photos: readonly LocalPhoto[]): boolean => {
      // A message not sent waits for « Réessayer »: the new text and photos stay in the input bar.
      if (first?.status === 'unsent') return false;
      // The bubble shows the text as sent: trimmed.
      const text = messageContent(content, photos.length);
      return text !== null && begin(text, photos);
    },
    [begin, first],
  );

  // Unreachable server: the offline banner says it.
  const failed = first?.status === 'unsent' ? first.failed : null;
  const error =
    failed === null || (offline && failed.failure?.kind === 'offline') ? null : failed.message;

  return (
    <KeyboardAvoidingView testID="home-screen" behavior="padding" style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <MenuButton />
      </View>

      <View style={styles.welcome}>
        <Murphy mood={welcome.night ? 'dodo' : 'content'} size={MASCOT_SIZE} />
        <Text accessibilityRole="header" testID="home-greeting" style={styles.greeting}>
          {welcome.greeting.title}
        </Text>
        <Text style={styles.question}>{welcome.greeting.question}</Text>
      </View>

      {first !== null && (
        <MessageBubble
          content={first.text}
          onCopy={ignoreCopy}
          photos={first.photos}
          sending={first.status === 'sending'}
          onResend={
            first.status === 'unsent'
              ? () => {
                  if (first.conversationId === null) begin(first.text, first.photos);
                  else deliver(first.conversationId, first.text, first.photos);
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
        <Composer replying={false} onSend={send} onStop={stop} onTextChange={disarmOpeningRule} />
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
