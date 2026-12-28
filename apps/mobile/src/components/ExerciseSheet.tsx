import type { TrainingExercise } from '@murphy/shared';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { exercisesApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { useConversationStore } from '../state/conversations';
import { exerciseCopy } from '../training/exerciseCopy';
import { isOffline } from '../training/offline';
import { colors, exerciseColors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { BackButton } from './BackButton';
import { HIDDEN } from './common';
import { ExerciseDrawings, ExercisePhotos } from './ExerciseDrawings';
import { useSessionTimerShown } from './sessionTimer';
import { SessionTimerBar } from './SessionTimerBar';

type Load =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  | { stage: 'ready'; exercise: TrainingExercise };

/** What the sheet says when no well-formed exercise id came with the address. */
const NO_EXERCISE = 'Exercice introuvable.';

/** What the sheet says in place of the drawings of an entry that has none (#394). */
const NO_DRAWING = 'Pas de dessin pour cet exercice.';

const LEVELS: Readonly<Record<NonNullable<TrainingExercise['level']>, string>> = {
  beginner: 'débutant',
  intermediate: 'intermédiaire',
  advanced: 'avancé',
};

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What the chips say, for a screen reader: each list named. */
function tagsSummary(exercise: TrainingExercise): string {
  const parts = [
    ['Muscles', exercise.primaryMuscles],
    ['Aussi', exercise.secondaryMuscles],
    ['Matériel', exercise.equipment],
    ['Niveau', exercise.level === null ? [] : [LEVELS[exercise.level]]],
  ] as const;
  return parts
    .filter(([, values]) => values.length > 0)
    .map(([name, values]) => `${name} : ${values.join(', ')}.`)
    .join(' ');
}

/**
 * The credit of an imported entry: the drawings and the steps of Everkinetic, with its license;
 * the photos and the steps of free-exercise-db, in the public domain.
 */
function creditOf(exercise: TrainingExercise): string | null {
  if (exercise.source === 'free-exercise-db') {
    return 'Photos et étapes : free-exercise-db (domaine public)';
  }
  if (exercise.source !== 'everkinetic') return null;
  const what = exercise.images === null ? 'Étapes' : 'Dessins et étapes';
  return `${what} : Everkinetic, ${exercise.license ?? 'CC BY-SA 4.0'}`;
}

function Chip({ text, primary = false }: { text: string; primary?: boolean }) {
  return <Text style={[styles.chip, primary && styles.chipPrimary]}>{capitalized(text)}</Text>;
}

interface ExerciseSheetProps {
  /** The entry of the catalog; `undefined` when the address gave none that can be read. */
  exerciseId: string | undefined;
  /** The tip Murphy tied to a pain for this exercise of a session (« Pour ton genou… »). */
  painTip: string | null;
  /** The session the sheet was opened from: the band of its timer follows (#406). */
  sessionId?: string | undefined;
}

/**
 * The sheet of an exercise (issue #329, maquette de l'entraînement, section 2): its two drawings,
 * its muscles, equipment and level, its steps, the mistakes to avoid and, when the session gives
 * one, the tip tied to a pain. An entry without drawings says so where they would be, then shows
 * its steps and muscles. The credit of Everkinetic leads to the Crédits screen. Every text of the
 * entry is shown as plain text. Opened from a session, the band of its rest or of its set timed
 * stays at the bottom (#406). Without the network (#463), an exercise of the week is read from the
 * copy kept on the phone, its drawings or photos with it.
 */
export function ExerciseSheet({ exerciseId, painTip, sessionId }: ExerciseSheetProps) {
  const insets = useSafeAreaInsets();
  const bandShown = useSessionTimerShown(sessionId);
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // Another exercise on the same screen (its address changed): nothing of the previous one stays
  // on screen while the new one is read.
  const [loadedId, setLoadedId] = useState(exerciseId);
  if (loadedId !== exerciseId) {
    setLoadedId(exerciseId);
    setLoad({ stage: 'loading' });
  }

  useEffect(() => {
    if (exerciseId === undefined) return undefined;
    // An object: TypeScript would narrow a `let` read after an `await`.
    const read = { current: true };
    // Whether the server answered, and whether the copy is on screen: a copy read late never
    // replaces the server's answer, and a failure of the server never replaces the copy shown.
    const seen = { answered: false, copy: false };
    // Already out of reach (#576): the copy at once, while the server is tried (a network that
    // does not answer takes its 15 s to fail).
    if (useConversationStore.getState().connectivity === 'offline') {
      void exerciseCopy.read(exerciseId).then((kept) => {
        if (!read.current || seen.answered || kept === null) return;
        seen.copy = true;
        setLoad({ stage: 'ready', exercise: kept.exercise });
      });
    }
    void (async () => {
      try {
        const exercise = await exercisesApi.getExercise(exerciseId);
        seen.answered = true;
        if (read.current) setLoad({ stage: 'ready', exercise });
      } catch (failure) {
        seen.answered = true;
        if (seen.copy && isOffline(failure)) return;
        // Out of reach (#463): the sheet kept with the week, if it is one of its exercises.
        const kept = isOffline(failure) ? await exerciseCopy.read(exerciseId) : null;
        if (!read.current) return;
        if (kept !== null) setLoad({ stage: 'ready', exercise: kept.exercise });
        else setLoad({ stage: 'failed', message: failureMessage(failureOf(failure)) });
      }
    })();
    return () => {
      read.current = false;
    };
  }, [exerciseId, attempt]);

  const retry = useCallback(() => {
    setLoad({ stage: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  // Without an id that can be read, nothing is asked: the exercise cannot exist.
  const shown: Load = exerciseId === undefined ? { stage: 'failed', message: NO_EXERCISE } : load;
  const exercise = shown.stage === 'ready' ? shown.exercise : null;
  const credit = exercise === null ? null : creditOf(exercise);

  return (
    <View testID="exercise-screen" style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <BackButton
          label="Retour"
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace('/');
          }}
        />
        <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>
          {exercise?.name ?? 'Exercice'}
        </Text>
      </View>

      {shown.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
      {shown.stage === 'failed' && (
        <View style={styles.failed}>
          <Text accessibilityLiveRegion="polite" style={styles.errorText}>
            {shown.message}
          </Text>
          {exerciseId !== undefined && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Réessayer"
              style={styles.retryButton}
              onPress={retry}
            >
              <Text style={styles.retryText}>Réessayer</Text>
            </Pressable>
          )}
        </View>
      )}
      {exercise !== null && (
        <ScrollView
          testID="exercise-content"
          // The band of the timer covers the gesture bar: the sheet ends above it.
          contentContainerStyle={[
            styles.content,
            { paddingBottom: (bandShown ? 0 : insets.bottom) + spacing[4] },
          ]}
        >
          {exercise.images === null ? (
            <Text style={styles.note}>{NO_DRAWING}</Text>
          ) : exercise.images.start.endsWith('.jpg') ? (
            <ExercisePhotos key={exercise.id} exerciseId={exercise.id} />
          ) : (
            <ExerciseDrawings key={exercise.id} exerciseId={exercise.id} />
          )}
          {credit !== null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={credit}
              accessibilityHint="Ouvre les crédits"
              style={styles.creditButton}
              onPress={() => {
                router.push('/credits');
              }}
            >
              <Text style={styles.credit}>{credit}</Text>
            </Pressable>
          )}

          <View accessible accessibilityLabel={tagsSummary(exercise)} style={styles.chips}>
            {exercise.primaryMuscles.map((muscle) => (
              <Chip key={`primary-${muscle}`} text={muscle} primary />
            ))}
            {exercise.secondaryMuscles.map((muscle) => (
              <Chip key={`secondary-${muscle}`} text={muscle} />
            ))}
            {exercise.equipment.map((item) => (
              <Chip key={`equipment-${item}`} text={item} />
            ))}
            {exercise.level !== null && <Chip text={LEVELS[exercise.level]} />}
          </View>

          {!exercise.translated && (
            <Text style={styles.note}>Texte en anglais : pas encore traduit.</Text>
          )}

          {exercise.steps.length > 0 && (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>
                Le mouvement
              </Text>
              {exercise.steps.map((step, index) => (
                // The steps are fixed for an entry: their place is their identity.
                <View key={String(index)} style={styles.line}>
                  <Text style={styles.marker}>{`${String(index + 1)}.`}</Text>
                  <Text style={styles.lineText}>{step}</Text>
                </View>
              ))}
            </View>
          )}

          {exercise.mistakes.length > 0 && (
            <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>
                À éviter
              </Text>
              {exercise.mistakes.map((mistake, index) => (
                <View key={String(index)} style={styles.line}>
                  <Text style={styles.marker} {...HIDDEN}>
                    •
                  </Text>
                  <Text style={styles.lineText}>{mistake}</Text>
                </View>
              ))}
            </View>
          )}

          {painTip !== null && (
            <Text testID="exercise-pain-tip" style={styles.tip}>
              {painTip}
            </Text>
          )}
        </ScrollView>
      )}
      <SessionTimerBar sessionId={sessionId} />
    </View>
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
    paddingBottom: spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  title: {
    flex: 1,
    color: colors.textStrong,
    // La barre du haut des maquettes : 20 px, gras.
    fontFamily: fontFamily.bold,
    fontSize: fontSize.heading,
  },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    padding: spacing[4],
  },
  failed: { padding: spacing[4], gap: spacing[3] },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  retryButton: {
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  retryText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  content: { padding: spacing[4], gap: spacing[4] },
  creditButton: { minHeight: MIN_TOUCH, justifyContent: 'center', marginTop: -spacing[3] },
  credit: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    textDecorationLine: 'underline',
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] },
  chip: {
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1],
    overflow: 'hidden',
    color: colors.text,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  chipPrimary: {
    borderColor: colors.accentDim,
    backgroundColor: colors.accentDim,
    color: colors.textStrong,
  },
  note: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  section: { gap: spacing[2] },
  sectionTitle: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  line: { flexDirection: 'row', gap: spacing[2] },
  marker: {
    minWidth: spacing[4],
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  lineText: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  tip: {
    padding: spacing[3],
    borderWidth: 1,
    borderColor: exerciseColors.tipBorder,
    borderRadius: radii.card,
    backgroundColor: colors.warningBackground,
    color: colors.warning,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.body,
    overflow: 'hidden',
  },
});
