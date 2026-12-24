import {
  TRAINING_DESCRIBE_PHASES_MESSAGE,
  type TrainingPhase,
  type TrainingProfile,
} from '@murphy/shared';
import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type LayoutRectangle,
} from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import {
  longDate,
  PHASE_STATE_LABELS,
  phaseState,
  phaseWeeksLabel,
  programProgress,
  programStage,
  programWeekState,
  weekCellLabel,
  type ProgramPosition,
  type ProgramWeekState,
} from '../format/training';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MIN_TOUCH,
  radii,
  spacing,
  trainingColors,
} from '../theme';
import { Chevron } from './Chevron';
import { HIDDEN } from './common';
import { Icon } from './Icon';
import { Target } from './icons';
import { StartDiscussionButton } from './StartDiscussionButton';
import { TrainingTimeline } from './TrainingTimeline';
import { TrainingWeekSheet } from './TrainingWeekSheet';
import { trainingStyles } from './TrainingParts';
import { useProgramOpen } from './useProgramOpen';

/** The first message of the discussion that prepares what comes after a program ended. */
const PREPARE_NEXT_MESSAGE =
  'Mon programme d’entraînement est terminé : aide-moi à préparer la suite.';

export interface TrainingProgramCardProps {
  position: ProgramPosition;
  /** The day and the hour of the review, for the sheet of a week. */
  profile: TrainingProfile | null;
  /** « Voir dans l’Historique », from the sheet of a week done. */
  onShowHistory: (weekNumber: number) => void;
}

/** What the card says of the cycle: the week and the phase, the day it starts, or its end. */
function cycleLabel(position: ProgramPosition): string {
  const stage = programStage(position.program, position.today);
  if (stage === 'upcoming') return `Commence le ${longDate(position.program.startDay)}`;
  if (stage === 'finished') return 'Programme terminé';
  return programProgress(position.program, position.currentWeek);
}

/**
 * The card of the program, at the head of the tab « Semaine » (#472, spec « La carte du
 * programme », mockup section 1): its title, its goal, where the cycle stands and the timeline of
 * its weeks. Folded by default; « Voir le programme » shows its phases, each with its weeks to
 * touch, and the state is kept on the phone. A week touched opens its sheet.
 */
export function TrainingProgramCard({
  position,
  profile,
  onShowHistory,
}: TrainingProgramCardProps) {
  const { program } = position;
  const [open, setOpen] = useProgramOpen();
  const [sheetWeek, setSheetWeek] = useState<number | null>(null);
  const [cardSize, setCardSize] = useState<CardSize | null>(null);
  const finished = programStage(program, position.today) === 'finished';
  const toggle = open ? 'Masquer le programme' : 'Voir le programme';
  return (
    <>
      <View
        testID="training-goal"
        style={styles.goal}
        onLayout={(event: LayoutChangeEvent) => {
          const { width, height } = event.nativeEvent.layout;
          setCardSize((size) =>
            size?.width === width && size.height === height ? size : { width, height },
          );
        }}
      >
        <GoalGradient size={cardSize} />
        <View style={styles.goalKey}>
          <Icon icon={Target} size={iconSize.step} color={colors.accent} />
          <Text style={styles.goalKeyText}>Programme</Text>
        </View>
        <Text style={styles.goalTitle}>{program.title}</Text>
        <Text style={styles.goalText}>{program.goal}</Text>
        <Text style={styles.goalMeta}>{cycleLabel(position)}</Text>
        <TrainingTimeline position={position} hidden={open} />
        {finished && (
          <View style={styles.next}>
            <StartDiscussionButton
              label="Préparer la suite avec Murphy"
              message={PREPARE_NEXT_MESSAGE}
            />
          </View>
        )}
        <Pressable
          testID="training-program-toggle"
          accessibilityRole="button"
          accessibilityLabel={toggle}
          accessibilityState={{ expanded: open }}
          style={styles.toggle}
          onPress={() => {
            setOpen(!open);
          }}
        >
          <Text style={styles.toggleText}>{toggle}</Text>
          <Chevron expanded={open} testID="training-program-chevron" color={colors.accent} />
        </Pressable>
      </View>
      {open && (
        <>
          <View testID="training-phases" style={trainingStyles.card}>
            {program.phases.map((phase) => (
              <TrainingPhaseRow
                key={phase.startWeek}
                position={position}
                phase={phase}
                selectedWeek={sheetWeek}
                onWeek={setSheetWeek}
              />
            ))}
          </View>
          {program.phases.some((phase) => phase.focus === null) && (
            <StartDiscussionButton
              label="Faire décrire les phases par Murphy"
              message={TRAINING_DESCRIBE_PHASES_MESSAGE}
            />
          )}
        </>
      )}
      {sheetWeek !== null && (
        <TrainingWeekSheet
          position={position}
          profile={profile}
          weekNumber={sheetWeek}
          onClose={() => {
            setSheetWeek(null);
          }}
          onShowHistory={onShowHistory}
        />
      )}
    </>
  );
}

/**
 * A phase of the program, unfolded (mockup section 1, « Dépliée »): its name, its weeks, its state,
 * what it works on — or « Pas encore décrite. » — and its weeks as pills to touch. The current
 * phase is lit.
 */
function TrainingPhaseRow({
  position,
  phase,
  selectedWeek,
  onWeek,
}: {
  position: ProgramPosition;
  phase: TrainingPhase;
  selectedWeek: number | null;
  onWeek: (weekNumber: number) => void;
}) {
  const state = phaseState(position, phase);
  const weeks = Array.from(
    { length: phase.endWeek - phase.startWeek + 1 },
    (_, index) => phase.startWeek + index,
  );
  return (
    <View
      testID="training-phase"
      style={[styles.phase, state === 'current' && styles.phaseCurrent]}
    >
      <View style={styles.phaseHead}>
        <Text style={styles.phaseName}>{phase.name}</Text>
        <Text style={styles.phaseWeeks}>{phaseWeeksLabel(phase)}</Text>
        <Text style={[styles.pill, pillStyles[state]]}>{PHASE_STATE_LABELS[state]}</Text>
      </View>
      <Text style={phase.focus === null ? styles.focusNone : styles.focus}>
        {phase.focus ?? 'Pas encore décrite.'}
      </Text>
      <View style={styles.weeks}>
        {weeks.map((week) => {
          const weekState = programWeekState(position, week);
          return (
            <Pressable
              key={week}
              accessibilityRole="button"
              accessibilityLabel={weekCellLabel(position, week)}
              accessibilityHint="Ouvre la semaine"
              style={[
                styles.week,
                weekStyles[weekState],
                week === selectedWeek && styles.weekSelected,
              ]}
              onPress={() => {
                onWeek(week);
              }}
            >
              <Text style={[styles.weekText, weekTextStyles[weekState]]}>{String(week)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** The measured size of the card, that its gradient covers. */
type CardSize = Pick<LayoutRectangle, 'width' | 'height'>;

/**
 * The background of the card, as the mockup paints it: a diagonal gradient from the dark violet
 * to the background of the cards. Drawn by react-native-svg, behind the texts, at the measured
 * size of the card: a size in percent is not always redrawn when the card grows (#530). Until
 * the card is measured, the whole of it in percent.
 */
function GoalGradient({ size }: { size: CardSize | null }) {
  const width = size?.width ?? '100%';
  const height = size?.height ?? '100%';
  return (
    <Svg
      testID="training-goal-gradient"
      style={[StyleSheet.absoluteFill, { width, height }]}
      width={width}
      height={height}
      {...HIDDEN}
    >
      <Defs>
        <LinearGradient id="training-goal-gradient" x1="0" y1="0" x2="1" y2="1">
          <Stop offset={0} stopColor={trainingColors.goalBackground} />
          <Stop offset={1} stopColor={trainingColors.goalGradientEnd} />
        </LinearGradient>
      </Defs>
      <Rect width={width} height={height} fill="url(#training-goal-gradient)" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  goal: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: trainingColors.goalLine,
    borderRadius: radii.card,
    paddingHorizontal: spacing[3],
    paddingTop: spacing[3],
    gap: 2,
  },
  goalKey: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  goalKeyText: {
    color: colors.accent,
    fontFamily: fontFamily.bold,
    fontSize: 12,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  goalTitle: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  goalText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: 14 },
  goalMeta: {
    marginTop: 2,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  next: { marginTop: spacing[3] },
  toggle: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
  },
  toggleText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: 14 },
  phase: {
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  phaseCurrent: { backgroundColor: trainingColors.todayRow },
  phaseHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing[2],
    rowGap: 2,
  },
  phaseName: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: 15 },
  phaseWeeks: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: 13 },
  pill: {
    marginLeft: 'auto',
    overflow: 'hidden',
    borderRadius: 999,
    paddingHorizontal: spacing[2],
    paddingVertical: 2,
    fontFamily: fontFamily.bold,
    fontSize: 12,
  },
  focus: {
    marginTop: spacing[1],
    marginBottom: spacing[2],
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: 14,
    lineHeight: 20,
  },
  focusNone: {
    marginTop: spacing[1],
    marginBottom: spacing[2],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: 14,
    fontStyle: 'italic',
  },
  weeks: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] },
  week: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: 10,
  },
  weekSelected: { borderWidth: 2, borderColor: colors.textStrong },
  weekText: { fontFamily: fontFamily.bold, fontSize: 14 },
});

const pillStyles = StyleSheet.create<Record<ProgramWeekState, object>>({
  done: { color: colors.success, backgroundColor: colors.successBackground },
  current: { color: colors.onPrimaryButton, backgroundColor: colors.accent },
  upcoming: { color: colors.textSecondary, backgroundColor: colors.userBubble },
});

const weekStyles = StyleSheet.create<Record<ProgramWeekState, object>>({
  done: { backgroundColor: colors.successBackground, borderColor: colors.successBackground },
  current: { backgroundColor: colors.accent, borderColor: colors.accent },
  upcoming: {},
});

const weekTextStyles = StyleSheet.create<Record<ProgramWeekState, object>>({
  done: { color: colors.success },
  current: { color: colors.onPrimaryButton },
  upcoming: { color: colors.text },
});
