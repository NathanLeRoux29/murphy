import type {
  TrainingExerciseProgressResponse,
  TrainingHistoryResponse,
  TrainingPain,
  TrainingSessionDetail,
} from '@murphy/shared';
import { router } from 'expo-router';
import { useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { trainingApi } from '../api';
import {
  formatKg,
  historySessionMeta,
  historySessionTitle,
  progressExerciseOf,
  sessionsDoneLabel,
} from '../format/training';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Icon } from './Icon';
import { ChevronRight } from './icons';
import { LineChart } from './LineChart';
import { SectionHeader, SessionTypeIcon, TabFailure, trainingStyles } from './TrainingParts';
import { useFocusLoad } from './useFocusLoad';
import { RefreshFailed } from './RefreshFailed';

/** Opens the sheet of an exercise of the catalog (#329). */
function openExercise(exerciseId: string): void {
  router.push({ pathname: '/exercises/[id]', params: { id: exerciseId } });
}

/** What a chip needs around it to be touched: 44 px tall, as any touch target. */
const CHIP_HEIGHT = 32;
const CHIP_SLOP = (MIN_TOUCH - CHIP_HEIGHT) / 2;

/**
 * The exercises of a session done, in order: one of the catalog opens its sheet, a free one (found
 * by Murphy, without a sheet) is plain text.
 */
function SessionExercises({ exercises }: { exercises: TrainingSessionDetail['exercises'] }) {
  if (exercises.length === 0) return null;
  return (
    <View style={styles.exercises}>
      {exercises.map(({ id, exerciseId, name }) =>
        exerciseId === null ? (
          <Text key={id} style={[styles.chip, styles.freeChip]}>
            {name}
          </Text>
        ) : (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={name}
            accessibilityHint="Ouvre la fiche de l’exercice"
            hitSlop={{ top: CHIP_SLOP, bottom: CHIP_SLOP }}
            style={[styles.chip, styles.linkChip]}
            onPress={() => {
              openExercise(exerciseId);
            }}
          >
            <Text style={styles.linkChipText}>{name}</Text>
          </Pressable>
        ),
      )}
    </View>
  );
}

/** What the tab shows: the history, the pains by id (to name them), and the progress. */
interface HistoryData {
  history: TrainingHistoryResponse;
  pains: ReadonlyMap<string, TrainingPain>;
  progress: TrainingExerciseProgressResponse | null;
}

/**
 * The history, then the progress of the exercise of the moment. The pains only name those noted
 * during a session, and the progress is a curve under the history: when their read fails, they
 * are left out and the history stays.
 */
async function readHistory(): Promise<HistoryData> {
  const [history, pains] = await Promise.all([
    trainingApi.getHistory(),
    trainingApi.getPains().catch(() => []),
  ]);
  const exerciseId = progressExerciseOf(history);
  const progress =
    exerciseId === null ? null : await trainingApi.getProgress(exerciseId).catch(() => null);
  return { history, pains: new Map(pains.map((pain) => [pain.id, pain])), progress };
}

/**
 * The tab « Historique » (#328, mockup section 1): the sessions done of the active program, by
 * week, the most recent first, each week with how many it planned; then the curve of the progress
 * of the exercise most recently done with a load. The server sends the weeks the most recent first
 * but the sessions of a week the oldest first: they are turned round here.
 */
export function TrainingHistory({
  currentWeek,
  shownWeek = null,
  onShowWeek,
  pageRefreshFailed = false,
}: {
  currentWeek: number;
  /** The week to bring into view, from the sheet of a week done (#472); `null` for none. */
  shownWeek?: number | null;
  /** Called with where that week stands, from the top of the tab's parent, once laid out. */
  onShowWeek?: (y: number) => void;
  /** The page already shows « Pas pu actualiser » (#520): the tab does not show a second one. */
  pageRefreshFailed?: boolean;
}) {
  const { load, retry } = useFocusLoad(readHistory);
  // Where the tab and the week to show stand: the week is brought into view once both are known.
  const tabY = useRef<number | null>(null);
  const weekY = useRef<number | null>(null);
  function reveal(): void {
    if (tabY.current !== null && weekY.current !== null) onShowWeek?.(tabY.current + weekY.current);
  }
  if (load.stage === 'loading') return <Text style={trainingStyles.hint}>Chargement…</Text>;
  if (load.stage === 'failed') return <TabFailure message={load.message} onRetry={retry} />;
  const { history, pains, progress } = load.value;
  return (
    <View
      testID="training-history"
      style={trainingStyles.tab}
      onLayout={(event) => {
        tabY.current = event.nativeEvent.layout.y;
        reveal();
      }}
    >
      {load.refreshFailed === true && !pageRefreshFailed && <RefreshFailed onRetry={retry} />}
      {history.weeks.length === 0 && (
        <Text style={trainingStyles.hint}>Aucune séance faite pour l’instant.</Text>
      )}
      {history.weeks.map((week) => (
        <View
          key={week.weekNumber}
          testID={`training-history-week-${String(week.weekNumber)}`}
          onLayout={
            week.weekNumber === shownWeek
              ? (event) => {
                  weekY.current = event.nativeEvent.layout.y;
                  reveal();
                }
              : undefined
          }
        >
          <SectionHeader
            title={
              week.weekNumber === currentWeek
                ? 'Cette semaine'
                : `Semaine ${String(week.weekNumber)}`
            }
          >
            <Text style={trainingStyles.hint}>
              {sessionsDoneLabel(week.sessions.length, week.plannedSessions)}
            </Text>
          </SectionHeader>
          {week.sessions.length > 0 && (
            <View style={trainingStyles.card}>
              {[...week.sessions].reverse().map((session) => (
                <View key={session.id} style={trainingStyles.row}>
                  <SessionTypeIcon type={session.type} />
                  <View style={trainingStyles.rowTexts}>
                    <Text style={trainingStyles.rowName}>{historySessionTitle(session)}</Text>
                    <Text style={trainingStyles.rowMeta}>{historySessionMeta(session, pains)}</Text>
                    <SessionExercises exercises={session.exercises} />
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>
      ))}
      {progress !== null && <Progress progress={progress} />}
    </View>
  );
}

/** The curve of the heaviest load of an exercise, session by session. */
function Progress({ progress }: { progress: TrainingExerciseProgressResponse }) {
  const loads = progress.points.flatMap((point) =>
    point.maxLoadKg === null ? [] : [point.maxLoadKg],
  );
  const first = loads[0];
  const last = loads[loads.length - 1];
  if (first === undefined || last === undefined) return null;
  const sessions = `${String(loads.length)} ${loads.length > 1 ? 'séances' : 'séance'}`;
  return (
    <View>
      <SectionHeader title="Progrès" />
      <View style={[trainingStyles.card, styles.chartCard]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${progress.name}, charge max`}
          accessibilityHint="Ouvre la fiche de l’exercice"
          style={styles.progressTitle}
          onPress={() => {
            openExercise(progress.exerciseId);
          }}
        >
          <Text style={trainingStyles.hint}>{`${progress.name}, charge max`}</Text>
          <Icon icon={ChevronRight} size={iconSize.small} color={colors.textSecondary} />
        </Pressable>
        <LineChart
          values={loads}
          min={Math.min(...loads)}
          max={Math.max(...loads)}
          color={colors.accent}
          label={`De ${formatKg(first)} à ${formatKg(last)} en ${sessions}`}
          startLabel={formatKg(first)}
          endLabel={formatKg(last)}
          height={70}
          dots
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  chartCard: { padding: spacing[3], gap: spacing[1] },
  progressTitle: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
  },
  exercises: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2], marginTop: spacing[2] },
  chip: {
    minHeight: CHIP_HEIGHT,
    borderWidth: 1,
    borderRadius: radii.card,
    paddingHorizontal: spacing[3],
    overflow: 'hidden',
  },
  freeChip: {
    borderColor: colors.borderStrong,
    color: colors.textSecondary,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
    lineHeight: CHIP_HEIGHT - 2,
  },
  linkChip: { justifyContent: 'center', borderColor: colors.accentDim },
  linkChipText: { color: colors.accent, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
});
