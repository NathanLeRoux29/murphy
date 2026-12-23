import type { TrainingProfile, TrainingProgram, TrainingSessionDetail } from '@murphy/shared';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  currentWeekLine,
  dayParts,
  formatClock,
  isReviewDay,
  sessionBadge,
  sessionsDoneLabel,
  weekDays,
  weekSessionMeta,
  type SessionBadge,
} from '../format/training';
import { todaysSession } from '../format/trainingSession';
import { colors, fontFamily, fontSize, radii, spacing, trainingColors } from '../theme';
import { SessionTypeIcon, trainingStyles } from './TrainingParts';
import { TrainingProgramCard } from './TrainingProgramCard';

export interface TrainingWeekProps {
  program: TrainingProgram;
  weekNumber: number;
  sessions: readonly TrainingSessionDetail[];
  /** For the line of the weekly review, on its day; `null` before the owner gave one. */
  profile: TrainingProfile | null;
  /** The server's day, `YYYY-MM-DD`. */
  today: string;
  /** The server's hour, `HH:mm`: the sheet of the next week says whether its review is ready. */
  time: string;
  /** « Voir dans l’Historique », from the sheet of a week done. */
  onShowHistory: (weekNumber: number) => void;
}

/**
 * The tab « Semaine » (#328, mockup section 1): the card of the program (#472), the week and its
 * sessions done, then the days of the week (from Monday to Sunday, 4 to 10 for the first), each
 * session with its kind, what it holds and its state; a day without any session is a day of rest.
 * A day of two sessions has two rows.
 */
export function TrainingWeek({
  program,
  weekNumber,
  sessions,
  profile,
  today,
  time,
  onShowHistory,
}: TrainingWeekProps) {
  const todays = todaysSession(sessions, today);
  const done = sessions.filter((session) => session.status === 'done').length;
  return (
    <View style={trainingStyles.tab}>
      <TrainingProgramCard
        position={{ program, currentWeek: weekNumber, today, time }}
        profile={profile}
        onShowHistory={onShowHistory}
      />
      <View testID="training-week-line" style={styles.weekLine}>
        <Text style={styles.weekLineText}>{currentWeekLine(program, weekNumber)}</Text>
        <Text style={styles.weekLineText}>{sessionsDoneLabel(done, sessions.length)}</Text>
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
  weekLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing[2],
    paddingHorizontal: 6,
    paddingTop: spacing[1],
  },
  weekLineText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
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
