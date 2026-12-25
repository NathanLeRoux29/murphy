import type { TrainingProgressResponse, TrainingSessionType } from '@murphy/shared';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { trainingApi } from '../api';
import { reported } from '../training/offline';
import {
  exerciseProgressDetail,
  runProgressDetail,
  type ProgressFigure,
  type ProgressSessionRow,
  type ProgressTrend,
  type RunCurve,
} from '../format/trainingProgress';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Icon } from './Icon';
import { BookOpen } from './icons';
import { LineChart } from './LineChart';
import { progressStyles, ProgressFrame } from './TrainingProgress';
import { SectionHeader, SessionTypeIcon, trainingStyles } from './TrainingParts';
import { useFocusLoad } from './useFocusLoad';

/** The screens of an exercise and of the runs read all the progress, as the Progrès screen. */
function readProgress(): Promise<TrainingProgressResponse> {
  return reported(trainingApi.getProgress());
}

function openSession(sessionId: string): void {
  router.push({ pathname: '/sessions/[id]', params: { id: sessionId } });
}

const FIGURE_COLORS: Record<ProgressTrend['tone'], string> = {
  better: colors.success,
  worse: colors.danger,
  same: colors.textStrong,
  first: colors.textStrong,
};

/** The two figures under a curve (mockup, parts 3 and 4): the record, and another. */
function Figures({
  first,
  second,
  secondColor = colors.textStrong,
}: {
  first: ProgressFigure;
  second: ProgressFigure;
  secondColor?: string;
}) {
  return (
    <View style={styles.figures}>
      {[
        { figure: first, color: colors.textStrong },
        { figure: second, color: secondColor },
      ].map(({ figure, color }) => (
        <View key={figure.label} style={styles.figure}>
          <Text style={[styles.figureValue, { color }]}>{figure.value}</Text>
          <Text style={styles.figureLabel}>{figure.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** The big curve of a screen, with its days under its ends. */
function BigChart({
  values,
  label,
  startLabel,
  endLabel,
}: {
  values: readonly number[];
  label: string;
  startLabel: string;
  endLabel: string;
}) {
  return (
    <LineChart
      values={values}
      min={Math.min(...values)}
      max={Math.max(...values)}
      color={colors.accent}
      label={label}
      startLabel={startLabel}
      endLabel={endLabel}
      height={120}
      dots
    />
  );
}

/** The sessions or the runs of a screen, the most recent first: a touch opens the session. */
function SessionRows({
  rows,
}: {
  rows: readonly (ProgressSessionRow & { type?: TrainingSessionType })[];
}) {
  return (
    <View style={trainingStyles.card}>
      {rows.map((row) => (
        <Pressable
          key={row.sessionId}
          testID="progress-session-row"
          accessibilityRole="button"
          accessibilityLabel={`${row.title}, ${row.detail}`}
          accessibilityHint="Ouvre la séance"
          style={trainingStyles.row}
          onPress={() => {
            openSession(row.sessionId);
          }}
        >
          {row.type !== undefined && <SessionTypeIcon type={row.type} />}
          <View style={trainingStyles.rowTexts}>
            <Text style={trainingStyles.rowName}>{row.title}</Text>
            <Text style={trainingStyles.rowMeta}>{row.detail}</Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

/** What the screen of an exercise says when the progress holds no exercise of its key. */
const UNKNOWN_EXERCISE = 'Cet exercice n’a pas encore de progrès.';

/**
 * The screen of an exercise (mockup, part 3): its big curve, its record and a second figure by
 * its kind, its sessions, each opening its session, and « Fiche de l’exercice » for an exercise
 * of the catalog. Reads the same progress as the Progrès screen.
 */
export function ExerciseProgress({ progressKey }: { progressKey: string }) {
  const { load, retry } = useFocusLoad(readProgress);
  const exercise =
    load.stage === 'ready'
      ? load.value.exercises.find((one) => one.key === progressKey)
      : undefined;
  return (
    <ProgressFrame
      testID="progress-exercise-screen"
      title={exercise?.name ?? 'Progrès'}
      load={load}
      retry={retry}
    >
      {() => {
        if (exercise === undefined) {
          return (
            <View style={trainingStyles.card}>
              <Text style={progressStyles.empty}>{UNKNOWN_EXERCISE}</Text>
            </View>
          );
        }
        const detail = exerciseProgressDetail(exercise);
        const { exerciseId } = exercise;
        return (
          <>
            <View style={[trainingStyles.card, styles.big]}>
              <Text style={trainingStyles.hint}>{detail.chartTitle}</Text>
              <BigChart
                values={detail.values}
                label={detail.chartLabel}
                startLabel={detail.startLabel}
                endLabel={detail.endLabel}
              />
              <Figures
                first={detail.record}
                second={detail.second}
                secondColor={FIGURE_COLORS[detail.second.tone]}
              />
            </View>
            <SectionHeader title="Séances" />
            <SessionRows rows={detail.sessions} />
            {exerciseId !== null && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Fiche de l’exercice"
                style={styles.link}
                onPress={() => {
                  router.push({ pathname: '/exercises/[id]', params: { id: exerciseId } });
                }}
              >
                <Icon icon={BookOpen} size={iconSize.small} color={colors.accent} />
                <Text style={styles.linkText}>Fiche de l’exercice</Text>
              </Pressable>
            )}
          </>
        );
      }}
    </ProgressFrame>
  );
}

const CURVES: readonly { key: RunCurve; label: string }[] = [
  { key: 'pace', label: 'Allure' },
  { key: 'distance', label: 'Distance' },
];

/** The switch between the curve of the pace and that of the distance (mockup, part 4). */
function CurveSwitch({
  curve,
  onChange,
}: {
  curve: RunCurve;
  onChange: (curve: RunCurve) => void;
}) {
  return (
    <View accessibilityRole="tablist" style={styles.switch}>
      {CURVES.map(({ key, label }) => (
        <Pressable
          key={key}
          accessibilityRole="tab"
          accessibilityLabel={label}
          accessibilityState={{ selected: curve === key }}
          style={[styles.switchItem, curve === key && styles.switchItemOn]}
          onPress={() => {
            onChange(key);
          }}
        >
          <Text style={[styles.switchText, curve === key && styles.switchTextOn]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** What the screen of the runs says when no run has a distance: no curve, no figure. */
const NO_DISTANCE = 'Aucune sortie notée avec sa distance pour l’instant.';

/**
 * The screen of the runs (mockup, part 4): the pace or the distance, run by run, the best pace and
 * the longest run, then every run, each opening its session; a run without a distance is listed
 * but has no point.
 */
export function RunProgress() {
  const { load, retry } = useFocusLoad(readProgress);
  const [curve, setCurve] = useState<RunCurve>('pace');
  return (
    <ProgressFrame testID="progress-run-screen" title="Course" load={load} retry={retry}>
      {({ runs }) => {
        const detail = runProgressDetail(runs, curve);
        return (
          <>
            <CurveSwitch curve={curve} onChange={setCurve} />
            <View style={[trainingStyles.card, styles.big]}>
              {detail.values.length === 0 ? (
                <Text style={trainingStyles.hint}>{NO_DISTANCE}</Text>
              ) : (
                <>
                  <Text style={trainingStyles.hint}>{detail.chartTitle}</Text>
                  <BigChart
                    values={detail.values}
                    label={detail.chartLabel}
                    startLabel={detail.startLabel}
                    endLabel={detail.endLabel}
                  />
                </>
              )}
              {detail.best !== null && detail.longest !== null && (
                <Figures first={detail.best} second={detail.longest} />
              )}
            </View>
            {detail.runs.length > 0 && (
              <>
                <SectionHeader title="Sorties" />
                <SessionRows rows={detail.runs} />
              </>
            )}
          </>
        );
      }}
    </ProgressFrame>
  );
}

const styles = StyleSheet.create({
  big: { padding: spacing[3], gap: spacing[2] },
  figures: { flexDirection: 'row', gap: spacing[4], marginTop: spacing[1] },
  figure: {
    flex: 1,
    backgroundColor: colors.userBubble,
    borderRadius: radii.control,
    paddingVertical: spacing[2],
    paddingHorizontal: spacing[3],
  },
  figureValue: { fontFamily: fontFamily.bold, fontSize: 17 },
  figureLabel: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: 12 },
  link: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    alignSelf: 'flex-start',
  },
  linkText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  switch: {
    flexDirection: 'row',
    padding: 3,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
  },
  switchItem: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
  },
  switchItemOn: { backgroundColor: colors.accentDim },
  switchText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  switchTextOn: { color: colors.textStrong },
});
