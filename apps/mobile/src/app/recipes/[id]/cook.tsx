import type { Recipe, Timer } from '@murphy/shared';
import { useKeepAwake } from 'expo-keep-awake';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { recipesApi, remindersApi } from '../../../api';
import { failureMessage, failureOf } from '../../../api/errors';
import {
  CookingListening,
  CookingProgress,
  CookingTimerRow,
} from '../../../components/CookingParts';
import { Icon } from '../../../components/Icon';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Timer as TimerIcon,
  Volume2,
  X,
} from '../../../components/icons';
import { askRating } from '../../../components/RecipeParts';
import { StartDiscussionButton } from '../../../components/StartDiscussionButton';
import {
  askMurphyLabel,
  askMurphyMessage,
  cookingReply,
  cookingServings,
  cookingTimerLabel,
  cookingTimers,
  spokenStep,
  stepUses,
  timerLaunched,
} from '../../../format/cooking';
import { RECIPE_NOT_FOUND, servingsLabel, stepDurationLabel } from '../../../format/recipes';
import { uuidParam } from '../../../navigation/params';
import { stopTimer, syncAppReminders } from '../../../reminders/app';
import { speechReady, useVoiceStore } from '../../../state/voice';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../../../theme';
import type { CookingHeard } from '../../../voice/cookingVoice';
import { useCookingVoice } from '../../../voice/useCookingVoice';

/** How far a swipe goes, in px, before it changes the step. */
const SWIPE_DISTANCE = 60;

type Load =
  { stage: 'loading' } | { stage: 'failed'; message: string } | { stage: 'ready'; recipe: Recipe };

/** The message of a failure, in French: the server's own, or the app's. */
function messageOf(error: unknown): string {
  return failureMessage(failureOf(error));
}

/**
 * The cooking mode (#588, mockup of the notebook, section 3): one step a screen, for the servings
 * chosen on the recipe, its progress, « Précédent » / « Suivant » and a swipe, the screen kept
 * awake. « Pour cette étape » shows the ingredients the step names; a step that gives a duration
 * launches its timer (`POST /timers`, the timers of today, which ring app closed), shown with its
 * countdown and « Arrêter ». « Terminé » notes the recipe cooked, closes the mode and lets the
 * recipe propose its stars. The speaker, when the voice is ready, reads the step aloud, then
 * listens for the commands, understood on the phone.
 */
export default function CookScreen() {
  useKeepAwake(undefined, { suppressDeactivateWarnings: true });
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id: string; servings?: string }>();
  const id = uuidParam(params.id);
  const [load, setLoad] = useState<Load>(() =>
    id === undefined ? { stage: 'failed', message: RECIPE_NOT_FOUND } : { stage: 'loading' },
  );
  const [index, setIndex] = useState(0);
  const [timers, setTimers] = useState<Timer[]>([]);
  const [stopped, setStopped] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const [launching, setLaunching] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSpeak = useVoiceStore(speechReady);

  const recipe = load.stage === 'ready' ? load.recipe : null;
  const servings = cookingServings(params.servings, recipe?.servings ?? 0);
  const steps = recipe?.steps ?? [];
  const step = steps[index];

  /** Launches the timer of the step on screen; says a failure under the step. */
  async function launchTimer(
    seconds: number,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    if (recipe === null || step === undefined) return { ok: false, message: RECIPE_NOT_FOUND };
    setError(null);
    setLaunching(true);
    try {
      const timer = await remindersApi.createTimer({
        label: cookingTimerLabel(recipe.title, step.text),
        durationMs: seconds * 1000,
      });
      setTimers((current) => [...current, timer]);
      setNow(Date.now());
      // Le téléphone programme sa sonnerie, qui sonne même l'appli fermée.
      void syncAppReminders();
      return { ok: true };
    } catch (failure) {
      const message = messageOf(failure);
      setError(message);
      return { ok: false, message };
    } finally {
      setLaunching(false);
    }
  }

  /** What a phrase heard does (`cookingReply`), understood on the phone. */
  async function hear(text: string): Promise<CookingHeard> {
    if (recipe === null) return { kind: 'unknown' };
    const action = cookingReply(text, { recipe, servings, index });
    switch (action.kind) {
      case 'go':
        go(action.index);
        return { kind: 'moved' };
      case 'timer': {
        const launched = await launchTimer(action.seconds);
        return {
          kind: 'say',
          text: launched.ok ? timerLaunched(action.seconds) : launched.message,
        };
      }
      case 'say':
      case 'stop':
      case 'unknown':
        return action;
    }
  }

  const voice = useCookingVoice(hear);
  const speaking = voice.state.phase !== 'off';

  /** Goes to the step `next`; the voice, when on, reads it. */
  function go(next: number): void {
    if (recipe === null) return;
    const target = recipe.steps[next];
    if (target === undefined) return;
    setIndex(next);
    setError(null);
    voice.state.read(spokenStep(next, recipe.steps.length, target.text));
  }

  // The swipe reads the latest step: the responder is made once.
  const swipe = useRef<(delta: number) => void>(() => undefined);
  swipe.current = (delta) => {
    go(index + delta);
  };
  const responder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          Math.abs(gesture.dx) > 12 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5,
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dx <= -SWIPE_DISTANCE) swipe.current(1);
          else if (gesture.dx >= SWIPE_DISTANCE) swipe.current(-1);
        },
      }),
    [],
  );

  useEffect(() => {
    if (id === undefined) return undefined;
    let current = true;
    recipesApi.getRecipe(id).then(
      (read) => {
        if (!current) return;
        setLoad({ stage: 'ready', recipe: read });
        // Les minuteurs de cette recette encore en marche, lancés avant de quitter le mode.
        remindersApi.listTimers().then(
          (all) => {
            if (current)
              setTimers((mine) => [...mine, ...cookingTimers(all, read.title, Date.now())]);
          },
          () => undefined,
        );
      },
      (failure: unknown) => {
        if (current) setLoad({ stage: 'failed', message: messageOf(failure) });
      },
    );
    return () => {
      current = false;
    };
  }, [id]);

  const running =
    recipe === null
      ? []
      : cookingTimers(timers, recipe.title, now).filter(
          (one, at, all) =>
            !stopped.has(one.id) && all.findIndex((other) => other.id === one.id) === at,
        );
  const ticking = running.length > 0;

  // Le compte à rebours avance chaque seconde, tant qu'un minuteur tourne.
  useEffect(() => {
    if (!ticking) return undefined;
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 1_000);
    return () => {
      clearInterval(interval);
    };
  }, [ticking]);

  async function stop(timer: Timer): Promise<void> {
    setStopped((current) => new Set(current).add(timer.id));
    await stopTimer(timer.id);
  }

  async function finish(): Promise<void> {
    if (recipe === null || finishing) return;
    setFinishing(true);
    setError(null);
    try {
      await recipesApi.markCooked(recipe.id);
    } catch (failure) {
      setError(messageOf(failure));
      setFinishing(false);
      return;
    }
    voice.state.stop();
    askRating(recipe.id);
    router.back();
  }

  const header = (
    <View style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Fermer le mode cuisine"
        style={styles.headerButton}
        onPress={() => {
          router.back();
        }}
      >
        <Icon icon={X} size={iconSize.header} color={colors.textStrong} />
      </Pressable>
      <Text numberOfLines={1} style={styles.headerTitle}>
        {recipe === null ? '' : `${recipe.title} · ${servingsLabel(servings)}`}
      </Text>
      {recipe !== null && canSpeak ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={speaking ? 'Arrêter la voix' : 'Lire à voix haute'}
          accessibilityState={{ selected: speaking }}
          style={styles.headerButton}
          onPress={() => {
            if (speaking) voice.state.stop();
            else if (step !== undefined) {
              void voice.begin(spokenStep(index, steps.length, step.text));
            }
          }}
        >
          <Icon
            icon={Volume2}
            size={iconSize.header}
            color={speaking ? colors.accent : colors.textStrong}
          />
        </Pressable>
      ) : (
        <View style={styles.headerButton} />
      )}
    </View>
  );

  if (recipe === null || step === undefined) {
    return (
      <View testID="cook-screen" style={styles.screen}>
        {header}
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          {load.stage === 'failed' ? load.message : 'Chargement…'}
        </Text>
      </View>
    );
  }

  const uses = stepUses(step.text, recipe, servings);
  const last = index === steps.length - 1;
  const { heard, said, notice, misunderstood, phase } = voice.state;

  return (
    <View testID="cook-screen" style={styles.screen}>
      {header}
      <View testID="cook-step" style={styles.body} {...responder.panHandlers}>
        <ScrollView contentContainerStyle={styles.content}>
          <CookingProgress index={index} total={steps.length} />
          <Text
            style={styles.count}
          >{`Étape ${String(index + 1)} sur ${String(steps.length)}`}</Text>
          <Text accessibilityLiveRegion="polite" style={styles.stepText}>
            {step.text}
          </Text>
          {uses.length > 0 && (
            <View style={styles.uses}>
              <Text style={styles.usesTitle}>Pour cette étape</Text>
              {uses.map((use, at) => (
                // Les ingrédients n'ont pas d'identifiant : leur place les distingue.
                <Text key={at} style={styles.use}>
                  {use}
                </Text>
              ))}
            </View>
          )}
          {step.durationSeconds !== null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Lancer ${stepDurationLabel(step.durationSeconds)}`}
              accessibilityState={{ busy: launching, disabled: launching }}
              disabled={launching}
              style={[styles.launch, launching && styles.off]}
              onPress={() => {
                if (step.durationSeconds !== null) void launchTimer(step.durationSeconds);
              }}
            >
              <Icon icon={TimerIcon} size={20} color={colors.accent} />
              <Text style={styles.launchText}>
                {`Lancer ${stepDurationLabel(step.durationSeconds)}`}
              </Text>
            </Pressable>
          )}
          {running.map((timer) => (
            <CookingTimerRow
              key={timer.id}
              timer={timer}
              title={recipe.title}
              now={now}
              onStop={() => {
                void stop(timer);
              }}
            />
          ))}
          {speaking && heard !== null && <Text style={styles.heard}>{`« ${heard} »`}</Text>}
          {speaking && said !== null && (
            <View style={styles.said}>
              <Text style={styles.saidWho}>Murphy :</Text>
              <Text style={styles.saidText}>{said}</Text>
            </View>
          )}
          {phase === 'listening' && <CookingListening />}
          {notice !== null && (
            <Text accessibilityLiveRegion="polite" style={styles.notice}>
              {notice}
            </Text>
          )}
          {misunderstood !== null && (
            <StartDiscussionButton
              label={askMurphyLabel(misunderstood)}
              message={askMurphyMessage(recipe.title, misunderstood)}
              onStarted={() => {
                voice.state.stop();
              }}
            />
          )}
          {error !== null && (
            <Text accessibilityLiveRegion="polite" style={styles.error}>
              {error}
            </Text>
          )}
        </ScrollView>
      </View>
      <View style={[styles.nav, { paddingBottom: insets.bottom + spacing[3] }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Précédent"
          accessibilityState={{ disabled: index === 0 }}
          disabled={index === 0}
          style={[styles.previous, index === 0 && styles.off]}
          onPress={() => {
            go(index - 1);
          }}
        >
          <Icon icon={ChevronLeft} size={20} color={colors.textStrong} />
          <Text style={styles.previousText}>Précédent</Text>
        </Pressable>
        {last ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Terminé"
            accessibilityState={{ busy: finishing, disabled: finishing }}
            disabled={finishing}
            style={[styles.next, finishing && styles.off]}
            onPress={() => {
              void finish();
            }}
          >
            <Icon icon={Check} size={20} color={colors.onPrimaryButton} />
            <Text style={styles.nextText}>Terminé</Text>
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Suivant"
            style={styles.next}
            onPress={() => {
              go(index + 1);
            }}
          >
            <Text style={styles.nextText}>Suivant</Text>
            <Icon icon={ChevronRight} size={20} color={colors.onPrimaryButton} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing[1],
    paddingBottom: spacing[1],
  },
  headerButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  hint: {
    paddingHorizontal: spacing[4],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  body: { flex: 1 },
  content: { paddingHorizontal: spacing[4], paddingTop: spacing[2], gap: 14 },
  count: { color: colors.textSecondary, fontFamily: fontFamily.bold, fontSize: 14 },
  stepText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: 26,
    lineHeight: 34,
  },
  uses: {
    gap: 2,
    paddingHorizontal: spacing[3],
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  usesTitle: {
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: 12,
    marginBottom: 2,
  },
  use: { color: colors.text, fontFamily: fontFamily.regular, fontSize: 15 },
  launch: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    backgroundColor: colors.accentDim,
  },
  launchText: { color: colors.accent, fontFamily: fontFamily.bold, fontSize: 17 },
  off: { opacity: 0.4 },
  heard: {
    alignSelf: 'flex-end',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.bubble,
    backgroundColor: colors.userBubble,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: 14,
  },
  said: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  saidWho: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: 15 },
  saidText: { flexShrink: 1, color: colors.text, fontFamily: fontFamily.regular, fontSize: 15 },
  notice: {
    color: colors.textSecondary,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  error: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  nav: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: spacing[4],
    paddingTop: spacing[2],
  },
  previous: {
    flex: 1,
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  previousText: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: 17 },
  next: {
    flex: 1,
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radii.card,
    backgroundColor: colors.primaryButton,
  },
  nextText: { color: colors.onPrimaryButton, fontFamily: fontFamily.bold, fontSize: 17 },
});
