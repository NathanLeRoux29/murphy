import type {
  TrainingExerciseProgressResponse,
  TrainingHistoryResponse,
  TrainingPain,
} from '@murphy/shared';
import { StyleSheet, Text, View } from 'react-native';

import { trainingApi } from '../api';
import {
  formatKg,
  historySessionMeta,
  historySessionTitle,
  progressExerciseOf,
  sessionsDoneLabel,
} from '../format/training';
import { colors, spacing } from '../theme';
import { LineChart } from './LineChart';
import { SectionHeader, SessionTypeIcon, TabFailure, trainingStyles } from './TrainingParts';
import { useFocusLoad } from './useFocusLoad';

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
export function TrainingHistory({ currentWeek }: { currentWeek: number }) {
  const { load, retry } = useFocusLoad(readHistory);
  if (load.stage === 'loading') return <Text style={trainingStyles.hint}>Chargement…</Text>;
  if (load.stage === 'failed') return <TabFailure message={load.message} onRetry={retry} />;
  const { history, pains, progress } = load.value;
  return (
    <View testID="training-history" style={trainingStyles.tab}>
      {history.weeks.length === 0 && (
        <Text style={trainingStyles.hint}>Aucune séance faite pour l’instant.</Text>
      )}
      {history.weeks.map((week) => (
        <View key={week.weekNumber}>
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
        <Text style={trainingStyles.hint}>{`${progress.name}, charge max`}</Text>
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
});
