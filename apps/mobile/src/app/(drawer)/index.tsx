import type { DocumentFile } from '@murphy/shared';
import {
  router,
  useFocusEffect,
  useIsFocused,
  useNavigation,
  type NavigationState,
} from 'expo-router';
import { useDrawerStatus } from 'expo-router/drawer';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppUpdateBanner } from '../../components/AppUpdateBanner';
import { Composer } from '../../components/Composer';
import { HandsFreeButton } from '../../components/HandsFreeButton';
import { MenuButton } from '../../components/MenuButton';
import { ToolsMenu } from '../../components/ToolsDrawer';
import { MessageBubble } from '../../components/MessageBubble';
import { Murphy } from '../../components/Murphy';
import { useKeyboardShown } from '../../components/useKeyboardShown';
import { useServerCheck } from '../../components/useServerCheck';
import type { LocalPhoto } from '../../photos/files';
import { loadCachedGreetings } from '../../greetings/cache';
import { refreshGreetings } from '../../greetings/refresh';
import {
  INTRO_GREETING,
  personalizedOf,
  pickGreeting,
  type Greeting,
} from '../../format/greetings';
import { useSharedFilesStore } from '../../share/store';
import { useConversationStore, type ActionResult } from '../../state/conversations';
import { messageContent } from '../../state/messageContent';
import { useOpeningScreenStore } from '../../state/openingScreen';
import { useMessageStore } from '../../state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** The mascot, large: the screen has nothing else to show yet. */
const MASCOT_SIZE = 96;

/** A failed creation: its French message, and the failure behind it. */
type FailedCreation = Extract<ActionResult<unknown>, { ok: false }>;

/** What a message carries besides its text. */
interface Attachments {
  photos: readonly LocalPhoto[];
  /** Already on the server: sent as soon as chosen. */
  documents: readonly DocumentFile[];
}

/**
 * The first message, before it reaches a conversation, with its photos and its documents:
 * `sending` while the conversation is being created; `unsent` when the creation failed (`failed`,
 * cleared once the screen is left), or when the user left the screen meanwhile (`conversationId`,
 * the conversation created for it).
 */
type FirstMessage = { text: string } & Attachments &
  (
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

/** What the screen shows while waiting: the greeting phrase of the visit. */
interface Welcome {
  greeting: Greeting;
}

/**
 * The welcome of a visit: a phrase drawn at once, without waiting for anything — from the
 * moment's list (joined by the weekend's by day), or, when the phone's cache holds Murphy's own
 * phrases of the day for the current moment, only among them. Without any conversation yet,
 * Murphy introduces itself instead. The mascot stays « content » day and night (#298): « dodo »
 * is reserved for the unreachable server.
 */
function drawWelcome(): Welcome {
  const now = new Date();
  const hasConversations = useConversationStore.getState().conversations.length > 0;
  const personalized = hasConversations ? personalizedOf(loadCachedGreetings(), now) : [];
  return {
    greeting: hasConversations ? pickGreeting({ now, personalized }) : INTRO_GREETING,
  };
}

/**
 * « Nouvelle discussion » (spec §3.3): the mascot, a greeting phrase (the introduction « Salut,
 * moi c'est Murphy. » until the first conversation exists), « De quoi veux-tu parler ? » and the
 * input bar. The phrase is drawn once per visit: it does not change while the screen is in view,
 * and a new draw happens on each return. Opening it creates no conversation: the conversation is
 * created only by the first send, which then sends the message through the message store and
 * opens the conversation. The one server call is the read of the personalized phrases
 * (`refreshGreetings`), at each visit: for the next one, and as the server check — while the
 * server stays unreachable, the screen shows « Murphy fait dodo » with « Réessayer » (#298), and
 * the offline banner above stays out of the way. The menu keeps this screen mounted: a draft
 * stays until it is sent, and so does a message not sent, with « Réessayer ».
 */
export default function NewConversationScreen() {
  // Out of sight (Réglages, a conversation, the side menu open over the screen, which keeps its
  // focus), a dictation under way is given up (#413).
  const drawerClosed = useDrawerStatus() === 'closed';
  const inSight = useIsFocused() && drawerClosed;
  const insets = useSafeAreaInsets();
  const keyboardShown = useKeyboardShown();
  const { offline, checking, retry } = useServerCheck();
  const [first, setFirst] = useState<FirstMessage | null>(null);
  // One creation at a time: a second press while the first one is under way does nothing.
  const creating = useRef(false);
  // Counts the times the screen was left (another screen, Réglages over it): a creation that ends
  // after it does not bring the user back.
  const leaves = useRef(0);
  const disarmOpeningRule = useOpeningRule();
  // « Partager vers Murphy »: the files shared wait here, in the input bar, for a new
  // conversation; the app opened by a share stays on this screen.
  const shared = useSharedFilesStore((state) => state.pending);
  const takeShared = useCallback(() => {
    useSharedFilesStore.getState().take();
    disarmOpeningRule();
  }, [disarmOpeningRule]);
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
   * the phrase on screen is already drawn and nothing here can change it. That read is also the
   * server check (#298): the screen shows « Murphy fait dodo » while the server stays
   * unreachable, from its own failure as from any other call's.
   */
  useFocusEffect(
    useCallback(() => {
      void refreshGreetings();
    }, []),
  );

  /**
   * The screen declares when it is in view, for the offline banner to step aside: it shows
   * « Murphy fait dodo » in full here when the server is unreachable (#298), and the banner
   * would say it twice.
   */
  useFocusEffect(
    useCallback(() => {
      useOpeningScreenStore.getState().setInView(true);
      return () => {
        useOpeningScreenStore.getState().setInView(false);
      };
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
   * Sends `text` and its attachments to the conversation just created through the message store
   * (its stream starts before the conversation is on screen, so no event is lost), then opens it.
   */
  const deliver = useCallback(
    (conversationId: string, text: string, { photos, documents }: Attachments) => {
      useMessageStore.getState().sendFirst(conversationId, text, photos, documents);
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
    (text: string, attachments: Attachments): boolean => {
      if (creating.current) return false;
      creating.current = true;
      const leavesAtStart = leaves.current;
      setFirst({ text, ...attachments, status: 'sending' });
      void useConversationStore
        .getState()
        .create()
        .then((created) => {
          creating.current = false;
          if (!created.ok) {
            setFirst({
              text,
              ...attachments,
              status: 'unsent',
              conversationId: null,
              failed: created,
            });
          } else if (leaves.current !== leavesAtStart) {
            setFirst({
              text,
              ...attachments,
              status: 'unsent',
              conversationId: created.value.id,
              failed: null,
            });
          } else {
            deliver(created.value.id, text, attachments);
          }
        });
      return true;
    },
    [deliver],
  );

  const send = useCallback(
    (
      content: string,
      photos: readonly LocalPhoto[],
      documents: readonly DocumentFile[],
    ): boolean => {
      // A message not sent waits for « Réessayer »: the new text and attachments stay in the
      // input bar.
      if (first?.status === 'unsent') return false;
      // The bubble shows the text as sent: trimmed.
      const text = messageContent(content, photos.length + documents.length);
      return text !== null && begin(text, { photos, documents });
    },
    [begin, first],
  );

  // Unreachable server: the offline banner says it.
  const failed = first?.status === 'unsent' ? first.failed : null;
  const error =
    failed === null || (offline && failed.failure?.kind === 'offline') ? null : failed.message;

  return (
    <KeyboardAvoidingView testID="home-screen" behavior="padding" style={styles.screen}>
      <View testID="home-header" style={[styles.header, { paddingTop: insets.top }]}>
        <MenuButton />
        <View style={styles.headerEnd}>
          {/* Mains libres (#415) : il crée la discussion au premier message. */}
          <HandsFreeButton />
          <ToolsMenu />
        </View>
      </View>
      {/* Une nouvelle version prête (#509) : tant qu'elle n'est pas installée, ou cachée. */}
      <AppUpdateBanner />

      {offline ? (
        // Le serveur est injoignable (#298) : « Murphy fait dodo » en grand, à la place de la
        // phrase. Le bandeau du haut se tait sur cet écran : c'est ici qu'on le dit, une fois.
        <View testID="home-dodo" style={styles.welcome}>
          {/* Le titre dit déjà « Murphy fait dodo » : la mascotte ne le répète pas, comme dans le bandeau. */}
          <Murphy mood="dodo" size={MASCOT_SIZE} accessible={false} />
          <Text accessibilityRole="header" testID="home-greeting" style={styles.greeting}>
            Murphy fait dodo
          </Text>
          <Text style={styles.question}>Je n’arrive pas à joindre le serveur.</Text>
          <Pressable
            accessibilityRole="button"
            // Longer than what it shows: a message not sent has its own « Réessayer ».
            accessibilityLabel="Réessayer de joindre le serveur"
            // `disabled` already adds `accessibilityState.disabled`.
            accessibilityState={{ busy: checking }}
            disabled={checking}
            testID="home-retry"
            style={styles.retryButton}
            onPress={retry}
          >
            {checking ? (
              <ActivityIndicator color={colors.accent} />
            ) : (
              <Text style={styles.retryText}>Réessayer</Text>
            )}
          </Pressable>
        </View>
      ) : (
        <View style={styles.welcome}>
          <Murphy mood="content" size={MASCOT_SIZE} />
          <Text accessibilityRole="header" testID="home-greeting" style={styles.greeting}>
            {welcome.greeting.title}
          </Text>
          <Text style={styles.question}>{welcome.greeting.question}</Text>
        </View>
      )}

      {first !== null && (
        <MessageBubble
          content={first.text}
          onCopy={ignoreCopy}
          photos={first.photos}
          documents={first.documents}
          sending={first.status === 'sending'}
          onResend={
            first.status === 'unsent'
              ? () => {
                  // Only the attachments: not the status of the message left unsent.
                  const { photos, documents } = first;
                  if (first.conversationId === null) begin(first.text, { photos, documents });
                  else deliver(first.conversationId, first.text, { photos, documents });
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
        <Composer
          replying={false}
          focused={inSight}
          onSend={send}
          onStop={stop}
          onTextChange={disarmOpeningRule}
          incoming={shared}
          onIncomingTaken={takeShared}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  // Le menu de côté à gauche, les outils à droite : chacun ferme sa marche.
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingLeft: spacing[1],
    paddingRight: spacing[1],
  },
  headerEnd: { flexDirection: 'row', alignItems: 'center' },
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
  retryButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  error: {
    marginHorizontal: spacing[4],
    marginTop: spacing[2],
    color: colors.danger,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
});
