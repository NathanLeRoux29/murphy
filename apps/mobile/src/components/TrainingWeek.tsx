import type { TrainingProfile, TrainingProgram, TrainingSessionDetail } from '@murphy/shared';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import {
  dayParts,
  formatClock,
  isReviewDay,
  longDate,
  programProgress,
  programStage,
  sessionBadge,
  weekDays,
  weekSessionMeta,
  type SessionBadge,
} from '../format/training';
import { todaysSession } from '../format/trainingSession';
import { colors, fontFamily, fontSize, iconSize, radii, spacing, trainingColors } from '../theme';
import { HIDDEN } from './common';
import { Icon } from './Icon';
import { Target } from './icons';
import { StartDiscussionButton } from './StartDiscussionButton';
import { SessionTypeIcon, trainingStyles } from './TrainingParts';

/** The first message of the discussion that prepares what comes after a program ended. */
const PREPARE_NEXT_MESSAGE =
  'Mon programme d’entraînement est terminé : aide-moi à préparer la suite.';

export interface TrainingWeekProps {
  program: TrainingProgram;
  weekNumber: number;
  sessions: readonly TrainingSessionDetail[];
  /** For the line of the weekly review, on its day; `null` before the owner gave one. */
  profile: TrainingProfile | null;
  /** The server's day, `YYYY-MM-DD`. */
  today: string;
}

/**
 * What the goal card says of the cycle: the week and the phase while the program runs, the day
 * it starts before, « Programme terminé » after its last week.
 */
function cycleOf(
  program: TrainingProgram,
  weekNumber: number,
  today: string,
): { label: string; ratio: number; finished: boolean } {
  const stage = programStage(program, today);
  if (stage === 'upcoming') {
    return { label: `Commence le ${longDate(program.startDay)}`, ratio: 0, finished: false };
  }
  if (stage === 'finished') return { label: 'Programme terminé', ratio: 1, finished: true };
  return { ...programProgress(program, weekNumber), finished: false };
}

/**
 * The tab « Semaine » (#328, mockup section 1): the goal and where the cycle stands, then the days
 * of the week (from Monday to Sunday, 4 to 10 for the first), each session with its kind, what it
 * holds and its state; a day without any session is a day of rest. A day of two sessions has two
 * rows.
 */
export function TrainingWeek({ program, weekNumber, sessions, profile, today }: TrainingWeekProps) {
  const progress = cycleOf(program, weekNumber, today);
  const todays = todaysSession(sessions, today);
  return (
    <View style={trainingStyles.tab}>
      <View testID="training-goal" style={styles.goal}>
        <GoalGradient />
        <View style={styles.goalKey}>
          <Icon icon={Target} size={iconSize.step} color={colors.accent} />
          <Text style={styles.goalKeyText}>Objectif</Text>
        </View>
        <Text style={styles.goalValue}>{program.goal}</Text>
        <Text style={styles.goalMeta}>{progress.label}</Text>
        <View style={styles.bar}>
          <View
            testID="training-goal-bar"
            style={[styles.barFill, { width: `${String(Math.round(progress.ratio * 100))}%` }]}
          />
        </View>
        {progress.finished && (
          <View style={styles.next}>
            <StartDiscussionButton
              label="Préparer la suite avec Murphy"
              message={PREPARE_NEXT_MESSAGE}
            />
          </View>
        )}
      </View>
      <View style={trainingStyles.card}>
        {weekDays(program, weekNumber).map((day) => {
          const ofDay = sessions
            .filter((session) => session.day === day)
            .sort((a, b) => (a.time ?? '24:00').localeCompare(b.time ?? '24:00'));
          if (ofDay.length === 0) {
            const review =
              profile !== null && isReviewDay(program, weekNumber, profile, day)
                ? `Bilan de la semaine à ${formatClock(profile.reviewTime)}`
                : null;
            return <RestRow key={day} day={day} today={today} review={review} />;
          }
          return ofDay.map((session) => (
            <SessionRow key={session.id} session={session} today={today} />
          ));
        })}
      </View>
      {todays !== null && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Commencer la séance du jour"
          style={styles.start}
          onPress={() => {
            openSession(todays.id);
          }}
        >
          <Text style={styles.startText}>Commencer la séance du jour</Text>
        </Pressable>
      )}
    </View>
  );
}

/** Opens the screen of a session (#331). */
function openSession(id: string): void {
  router.push({ pathname: '/sessions/[id]', params: { id } });
}

/**
 * The background of the goal card, as the mockup paints it: a diagonal gradient from the dark
 * violet to the background of the cards. Drawn by react-native-svg, behind the texts.
 */
function GoalGradient() {
  return (
    <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" {...HIDDEN}>
      <Defs>
        <LinearGradient id="training-goal-gradient" x1="0" y1="0" x2="1" y2="1">
          <Stop offset={0} stopColor={trainingColors.goalBackground} />
          <Stop offset={1} stopColor={trainingColors.goalGradientEnd} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#training-goal-gradient)" />
    </Svg>
  );
}

/** The day at the left of a row: « LUN » over « 28 ». */
function DayLabel({ day }: { day: string }) {
  const { weekday, date } = dayParts(day);
  return (
    <View style={styles.day}>
      <Text style={styles.dayName}>{weekday}</Text>
      <Text style={styles.dayDate}>{date}</Text>
    </View>
  );
}

/**
 * A session of the week; a touch opens it. Said in one piece to screen readers: day, title,
 * details, state; today's day says « aujourd’hui » when no badge says it already.
 */
function SessionRow({ session, today }: { session: TrainingSessionDetail; today: string }) {
  const meta = weekSessionMeta(session);
  const badge = sessionBadge(session, today);
  const saysToday = session.day === today && badge?.tone !== 'today';
  const label = [
    dayParts(session.day).name,
    saysToday ? 'aujourd’hui' : undefined,
    session.title,
    meta,
    badge?.label,
  ]
    .filter((part) => part !== undefined)
    .join(', ');
  return (
    <Pressable
      testID="training-day"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Ouvre la séance"
      style={[trainingStyles.row, session.day === today && styles.todayRow]}
      onPress={() => {
        openSession(session.id);
      }}
    >
      <DayLabel day={session.day} />
      <SessionTypeIcon type={session.type} />
      <View style={trainingStyles.rowTexts}>
        <Text style={trainingStyles.rowName}>{session.title}</Text>
        <Text style={trainingStyles.rowMeta}>{meta}</Text>
      </View>
      {badge !== null && <Badge badge={badge} />}
    </Pressable>
  );
}

/** A day without any session: « Repos », and the weekly review on its day. */
function RestRow({ day, today, review }: { day: string; today: string; review: string | null }) {
  const label = [dayParts(day).name, day === today ? 'aujourd’hui' : null, 'Repos', review]
    .filter((part) => part !== null)
    .join(', ');
  return (
    <View
      testID="training-day"
      accessible
      accessibilityLabel={label}
      style={[trainingStyles.row, day === today && styles.todayRow]}
    >
      <DayLabel day={day} />
      <SessionTypeIcon type="rest" />
      <View style={trainingStyles.rowTexts}>
        <Text style={styles.restName}>Repos</Text>
        {review !== null && <Text style={trainingStyles.rowMeta}>{review}</Text>}
      </View>
    </View>
  );
}

/** The state of a session, as a small pill. */
function Badge({ badge }: { badge: SessionBadge }) {
  return <Text style={[styles.badge, badgeStyles[badge.tone]]}>{badge.label}</Text>;
}

const styles = StyleSheet.create({
  goal: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: trainingColors.goalLine,
    borderRadius: radii.card,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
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
  goalValue: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  goalMeta: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  bar: {
    height: 6,
    marginTop: spacing[2],
    borderRadius: 9,
    overflow: 'hidden',
    backgroundColor: trainingColors.goalLine,
  },
  barFill: { height: '100%', backgroundColor: colors.accent },
  next: { marginTop: spacing[3] },
  todayRow: { backgroundColor: trainingColors.todayRow },
  start: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderRadius: radii.card,
    backgroundColor: colors.accent,
  },
  startText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  day: { width: 34, alignItems: 'center' },
  dayName: { color: colors.textSecondary, fontFamily: fontFamily.bold, fontSize: 11 },
  dayDate: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: 17 },
  restName: { color: colors.textSecondary, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  badge: {
    overflow: 'hidden',
    borderRadius: 999,
    paddingHorizontal: spacing[2],
    paddingVertical: 2,
    fontFamily: fontFamily.bold,
    fontSize: 12,
  },
});

const badgeStyles = StyleSheet.create({
  done: { color: colors.success, backgroundColor: colors.successBackground },
  today: { color: colors.onPrimaryButton, backgroundColor: colors.accent },
  moved: { color: colors.warning, backgroundColor: colors.warningBackground },
  skipped: {
    color: colors.textSecondary,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
});
