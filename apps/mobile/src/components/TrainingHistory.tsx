import type { TrainingHistoryResponse, TrainingPain, TrainingSessionDetail } from '@murphy/shared';
import { router } from 'expo-router';
import { useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { trainingApi } from '../api';
import { readTraining } from '../training/offline';
import { historySessionMeta, historySessionTitle, sessionsDoneLabel } from '../format/training';
import { NO_PROGRESS, progressLines, type ProgressLine } from '../format/trainingProgress';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Icon } from './Icon';
import { ChevronRight } from './icons';
import { openProgressLine, ProgressRow } from './TrainingProgressRows';
import { SectionHeader, SessionTypeIcon, TabFailure, trainingStyles } from './TrainingParts';
import { useFocusLoad } from './useFocusLoad';
import { RefreshFailed } from './RefreshFailed';
import { useRereadOnReconnect } from './OfflineBand';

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

/** What the tab shows: the history, the pains by id (to name them), and the lines of progress. */
interface HistoryData {
  history: TrainingHistoryResponse;
  pains: ReadonlyMap<string, TrainingPain>;
  /** `null` when their read failed. */
  progress: ProgressLine[] | null;
}

/**
 * The history, the pains and the progress, read together. The pains only name those noted during
 * a session, and the progress is a section under the history: when their read fails, they are
 * left out and the history stays.
 */
async function readHistory(): Promise<HistoryData> {
  const [history, pains, progress] = await Promise.all([
    readTraining((api) => api.getHistory()),
    trainingApi.getPains().catch(() => []),
    trainingApi.getProgress().then(progressLines, () => null),
  ]);
  return { history, pains: new Map(pains.map((pain) => [pain.id, pain])), progress };
}

/** How many lines of progress the tab shows before « Voir tous les progrès » (design, « Appli »). */
const PREVIEW_LINES = 3;

/**
 * The tab « Historique » (#328, mockup section 1): the sessions done of the active program, by
 * week, the most recent first, each week with how many it planned; then the section « Progrès »
 * (#529). The server sends the weeks the most recent first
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
  /**
   * The page already shows « Pas pu actualiser » (#520), or the band « Hors connexion » (#463):
   * the tab does not say it a second time.
   */
  pageRefreshFailed?: boolean;
}) {
  const { load, retry, reread } = useFocusLoad(readHistory);
  useRereadOnReconnect(reread);
  // Where the tab and the week to show stand: the week is brought into view once both are known.
  const tabY = useRef<number | null>(null);
  const weekY = useRef<number | null>(null);
  function reveal(): void {
    if (tabY.current !== null && weekY.current !== null) onShowWeek?.(tabY.current + weekY.current);
  }
  if (load.stage === 'loading') return <Text style={trainingStyles.hint}>Chargement…</Text>;
  if (load.stage === 'failed' && load.offline === true) {
    // Not kept on the phone (#463): the history stays online.
    return <Text style={trainingStyles.hint}>L’historique s’affichera avec le réseau.</Text>;
  }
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
      {progress !== null && <ProgressPreview lines={progress} />}
    </View>
  );
}

/**
 * The section « Progrès » of the tab (mockup, parts 1 and 5): the 3 lines done the most recently,
 * then « Voir tous les progrès (N) », which opens the Progrès screen; before any set noted, what
 * will come there.
 */
function ProgressPreview({ lines }: { lines: readonly ProgressLine[] }) {
  return (
    <View>
      <SectionHeader title="Progrès" />
      <View style={trainingStyles.card}>
        {lines.length === 0 ? (
          <Text style={styles.noProgress}>{NO_PROGRESS}</Text>
        ) : (
          <>
            {lines.slice(0, PREVIEW_LINES).map((line) => (
              <ProgressRow
                key={line.key}
                line={line}
                withCount={false}
                onPress={() => {
                  openProgressLine(line);
                }}
              />
            ))}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Voir tous les progrès (${String(lines.length)})`}
              style={styles.more}
              onPress={() => {
                router.push('/progress');
              }}
            >
              <Text
                style={styles.moreText}
              >{`Voir tous les progrès (${String(lines.length)})`}</Text>
              <Icon icon={ChevronRight} size={iconSize.small} color={colors.accent} />
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  noProgress: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    padding: spacing[4],
  },
  more: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[1],
  },
  moreText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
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
