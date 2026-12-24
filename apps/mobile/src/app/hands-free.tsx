import { useKeepAwake } from 'expo-keep-awake';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import { ActionCards } from '../components/ActionCards';
import { Icon } from '../components/Icon';
import { Mic, MicOff, X } from '../components/icons';
import { Murphy } from '../components/Murphy';
import { currentStep } from '../format/activity';
import { uuidParam } from '../navigation/params';
import { actionCardHandlers } from '../state/actionCard';
import { displayTitle, useConversationStore } from '../state/conversations';
import { useMessageStore } from '../state/messages';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import type { HandsFreePhase, HandsFreeState } from '../voice/handsFree';
import { useHandsFree } from '../voice/useHandsFree';
import { useSpeechMouth } from '../voice/useSpeechMouth';

/** The mascot, large, in the middle of its rings (mockup, section 3). */
const MASCOT_SIZE = 120;
const ORB_SIZE = 200;
/** How much the rings grow at the loudest voice. */
const RING_GROWTH = 0.12;

/** What the big line says, by phase, when nothing went wrong. */
const STATES: Readonly<Record<HandsFreePhase, string>> = {
  // The microphone is not recording yet (#515): nothing invites to speak before it does.
  opening: '…',
  listening: 'Je t’écoute…',
  thinking: 'Je réfléchis…',
  speaking: 'Murphy parle',
  paused: 'En pause',
};

/**
 * The small line under it, by phase; while thinking, the status line of the reply; none while the
 * microphone opens.
 */
const SUBS: Readonly<Record<Exclude<HandsFreePhase, 'thinking' | 'opening'>, string>> = {
  listening: 'Parle, j’envoie quand tu te tais.',
  speaking: 'Touche l’écran pour le couper.',
  paused: 'Touche Reprendre pour continuer.',
};

/**
 * Rendered while the mode listens, thinks or speaks: the screen stays on. Paused, it may go off
 * as usual (#523).
 */
function KeepAwake() {
  useKeepAwake(undefined, { suppressDeactivateWarnings: true });
  return null;
}

/** What the reply under way does now (« regarde ton programme »), or `null`. */
function useReplyStatus(): string | null {
  return useMessageStore((state) => {
    const key = state.keys.at(-1);
    const reply = key === undefined ? undefined : state.messages[key];
    if (reply?.role !== 'assistant' || reply.status !== 'streaming') return null;
    return currentStep(reply.activity ?? [])?.step.label ?? null;
  });
}

/**
 * The rings around Murphy: three that follow the voice while he listens, two while he speaks,
 * one calm ring otherwise.
 */
function Rings({ phase, level }: { phase: HandsFreePhase; level: Animated.Value }) {
  const grow = level.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1 + RING_GROWTH],
    extrapolate: 'clamp',
  });
  if (phase === 'thinking' || phase === 'paused' || phase === 'opening') {
    return <View style={[styles.ring, styles.ringCalm]} />;
  }
  const listening = phase === 'listening';
  return (
    <>
      {listening && (
        <Animated.View style={[styles.ring, styles.ringOuter, { transform: [{ scale: grow }] }]} />
      )}
      <Animated.View style={[styles.ring, listening ? { transform: [{ scale: grow }] } : null]} />
      <View style={[styles.ring, styles.ringInner]} />
    </>
  );
}

/** One round button of the bottom, with its word under it. */
function RoundButton({
  label,
  icon,
  end = false,
  onPress,
}: {
  label: string;
  icon: typeof Mic;
  end?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.roundButton}
      onPress={onPress}
    >
      <View style={[styles.round, end && styles.roundEnd]}>
        <Icon icon={icon} size={iconSize.large} color={end ? colors.dangerSoft : colors.text} />
      </View>
      <Text style={styles.roundLabel}>{label}</Text>
    </Pressable>
  );
}

/**
 * The hands-free mode (#415, mockup section 3): a full screen over the conversation (or a new
 * one), where Murphy listens, thinks and answers aloud, then listens again, until « Terminer ».
 * A touch of the screen cuts him; a card waits for « oui » or « non ». Everything is also written
 * in the conversation. The screen stays on while it is open.
 */
export default function HandsFreeScreen() {
  const params = useLocalSearchParams<{ conversation?: string | string[] }>();
  const initial = uuidParam(params.conversation) ?? null;
  const insets = useSafeAreaInsets();
  const { store, conversationId, rings } = useHandsFree(initial, useIsFocused());
  const mouth = useSpeechMouth();
  const view = useStore(
    store,
    useShallow((state: HandsFreeState) => ({
      phase: state.phase,
      mood: state.mood,
      heard: state.heard,
      said: state.said,
      notice: state.notice,
      asking: state.asking.length > 0,
      cards: state.cards,
    })),
  );
  const title = useConversationStore((state) =>
    displayTitle(state.conversations.find((item) => item.id === conversationId)),
  );
  const replyStatus = useReplyStatus();
  const actions = useMessageStore(
    useShallow((state) =>
      view.cards.flatMap((id) => {
        const action = state.shownAction(id);
        return action === undefined ? [] : [action];
      }),
    ),
  );
  const sending = useMessageStore((state) => state.sendingActions);

  const { phase } = view;
  const cuttable = phase === 'speaking' || phase === 'thinking';
  const sub = phase === 'thinking' ? replyStatus : phase === 'opening' ? null : SUBS[phase];
  const interrupt = () => {
    store.getState().interrupt();
  };

  function end(): void {
    store.getState().close();
    // Over a new conversation, created here: back to it, where everything is written. Replaced,
    // not stacked over: this screen goes, with its microphone and the screen kept awake.
    if (conversationId !== null && conversationId !== initial) {
      router.replace({ pathname: '/c/[id]', params: { id: conversationId } });
    } else {
      router.back();
    }
  }

  return (
    <Pressable
      testID="hands-free-screen"
      // A touch anywhere cuts Murphy: screen readers have « Couper Murphy » on the mascot.
      accessible={false}
      style={[styles.screen, { paddingTop: insets.top + spacing[3] }]}
      onPress={cuttable ? interrupt : undefined}
    >
      {phase === 'paused' ? null : <KeepAwake />}
      <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
        {`Mains libres · ${title}`}
      </Text>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Pressable
          {...(cuttable
            ? {
                accessibilityRole: 'button',
                accessibilityLabel: 'Couper Murphy',
                onPress: interrupt,
              }
            : { accessible: false })}
          style={styles.orb}
        >
          <Rings phase={phase} level={rings} />
          <Murphy mood={view.mood} size={MASCOT_SIZE} mouth={mouth} accessible={false} />
        </Pressable>
        <Text accessibilityLiveRegion="polite" style={styles.state}>
          {view.notice ?? STATES[phase]}
        </Text>
        {sub !== null && <Text style={styles.sub}>{sub}</Text>}

        {actions.length > 0 && (
          <View style={styles.cards}>
            <ActionCards actions={actions} handlers={actionCardHandlers} sending={sending} />
          </View>
        )}
        {view.asking && (
          <View style={styles.ask}>
            <Icon icon={Mic} size={iconSize.small} color={colors.accent} />
            <Text style={styles.askText}>Réponds « oui » ou « non »</Text>
          </View>
        )}

        <View style={styles.captions}>
          {phase === 'speaking' && view.said !== null ? (
            <View>
              <Text style={styles.himLabel}>Murphy</Text>
              <Text style={styles.him}>{view.said}</Text>
            </View>
          ) : (
            view.heard !== null && <Text style={styles.you}>{view.heard}</Text>
          )}
        </View>
      </ScrollView>

      <View style={[styles.buttons, { paddingBottom: insets.bottom + spacing[4] }]}>
        {phase === 'paused' ? (
          <RoundButton
            label="Reprendre"
            icon={Mic}
            onPress={() => {
              store.getState().resume();
            }}
          />
        ) : (
          <RoundButton
            label="Pause"
            icon={MicOff}
            onPress={() => {
              store.getState().pause();
            }}
          />
        )}
        <RoundButton label="Terminer" icon={X} end onPress={end} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background, paddingHorizontal: spacing[4] },
  title: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
    minHeight: MIN_TOUCH,
    textAlignVertical: 'center',
  },
  body: { flexGrow: 1, gap: spacing[2], paddingBottom: spacing[3] },
  orb: {
    width: ORB_SIZE,
    height: ORB_SIZE,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing[6],
    marginBottom: spacing[1],
  },
  ring: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: ORB_SIZE,
    borderWidth: 2,
    borderColor: colors.ring,
  },
  ringOuter: { top: -14, right: -14, bottom: -14, left: -14, borderColor: colors.ringFaint },
  ringInner: { top: 18, right: 18, bottom: 18, left: 18, borderColor: colors.ringStrong },
  ringCalm: { borderColor: colors.ringCalm },
  state: {
    color: colors.textStrong,
    fontFamily: fontFamily.extraBold,
    fontSize: fontSize.heading,
    textAlign: 'center',
  },
  sub: {
    color: colors.textSecondary,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
    textAlign: 'center',
  },
  cards: { marginTop: spacing[3] },
  ask: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
  },
  askText: { color: colors.accent, fontFamily: fontFamily.bold, fontSize: fontSize.caption },
  captions: { marginTop: 'auto', paddingTop: spacing[3], gap: spacing[2] },
  you: {
    alignSelf: 'flex-end',
    maxWidth: '88%',
    backgroundColor: colors.userBubble,
    borderRadius: radii.bubble,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  him: {
    paddingHorizontal: spacing[1],
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    lineHeight: 22,
  },
  himLabel: {
    paddingHorizontal: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  buttons: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: spacing[4],
    paddingTop: spacing[2],
  },
  roundButton: { alignItems: 'center', gap: spacing[1] },
  round: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.userBubble,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  roundEnd: { backgroundColor: colors.endBackground, borderColor: colors.endBorder },
  roundLabel: {
    color: colors.textSecondary,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
});
