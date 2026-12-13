import type { TrainingSessionDetail, TrainingSessionRescheduleRequest } from '@murphy/shared';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { trainingApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { dayParts, formatClock, longDate } from '../format/training';
import { moveButtonLabel, moveTargets, type MoveTarget } from '../format/trainingSession';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { BottomSheet, SheetError } from './BottomSheet';
import { Icon } from './Icon';
import { CalendarDays, Redo2, Repeat, SkipForward } from './icons';
import type { LucideIcon } from 'lucide-react-native';
import { StartDiscussionButton } from './StartDiscussionButton';

/** What a change gave back: the session as it now stands, and what to say of it. */
export interface RescheduleDone {
  session: TrainingSessionDetail;
  notice: string | null;
}

interface TrainingSessionMenuProps {
  session: TrainingSessionDetail;
  /** The server's day. */
  today: string;
  /** The seven days of the session's week; none when its program is no longer active. */
  days: readonly string[];
  /** The sessions of that week, to grey out the days already taken. */
  week: readonly TrainingSessionDetail[];
  onClose: () => void;
  onDone: (done: RescheduleDone) => void;
}

/** What a target day says to screen readers: « jeudi 31 », « lundi 28, passé »… */
function targetLabel(target: MoveTarget): string {
  const { name } = dayParts(target.day);
  if (target.state === 'past') return `${name}, passé`;
  if (target.state === 'busy') return `${name}, déjà une séance`;
  if (target.state === 'current') return `${name}, jour de la séance`;
  return name;
}

/** A day `YYYY-MM-DD` at an hour, on the phone's clock: what the time picker starts from. */
function wallTime(day: string, time: string | null): Date {
  const [hours = 18, minutes = 0] = (time ?? '18:00').split(':').map(Number);
  return new Date(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)),
    hours,
    minutes,
  );
}

function timeOf(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** The first message of the discussion that replaces an exercise (mockup, section 2). */
function replaceMessage(session: TrainingSessionDetail, exercise: string): string {
  return `Dans ma séance « ${session.title} » du ${longDate(session.day)}, propose-moi une variante pour « ${exercise} ».`;
}

/**
 * The ⋮ menu of a session (#331, mockup of the training, section 5): move it to another day of
 * its week, at its hour or another one; postpone it to the week after; skip it; or ask Murphy
 * for a variant of one of its exercises. The three changes apply at once — the owner makes them —
 * and each is sent once: a postponement repeated would push the session two weeks away, so the
 * buttons wait for the answer and nothing is queued offline.
 */
export function TrainingSessionMenu({
  session,
  today,
  days,
  week,
  onClose,
  onDone,
}: TrainingSessionMenuProps) {
  const [day, setDay] = useState<string | null>(null);
  const [time, setTime] = useState(session.time);
  const [picking, setPicking] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set at once: a second press in the same frame sends nothing.
  const sending = useRef(false);

  const targets = moveTargets(days, week, session, today);
  const canMove = day !== null || time !== session.time;

  async function apply(change: TrainingSessionRescheduleRequest): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await trainingApi.reschedule(session.id, change);
      const notice =
        change.action === 'move'
          ? `Séance déplacée au ${longDate(next.day)}.`
          : change.action === 'postpone'
            ? `Séance reportée au ${longDate(next.day)}.`
            : null;
      onDone({ session: next, notice });
    } catch (failure) {
      setError(failureMessage(failureOf(failure)));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <BottomSheet testID="session-menu" title={session.title} onClose={onClose}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {targets.length > 0 && (
          <>
            <OptionTitle icon={CalendarDays} text="Déplacer à un autre jour" />
            <View style={styles.days}>
              {targets.map((target) => {
                const off = target.state !== 'free';
                const chosen = target.day === day;
                return (
                  <Pressable
                    key={target.day}
                    accessibilityRole="button"
                    accessibilityLabel={targetLabel(target)}
                    accessibilityState={{ disabled: off || busy, selected: chosen }}
                    disabled={off || busy}
                    style={[
                      styles.day,
                      target.state === 'current' && styles.dayCurrent,
                      (target.state === 'past' || target.state === 'busy') && styles.dayOff,
                      chosen && styles.dayOn,
                    ]}
                    onPress={() => {
                      setDay(target.day);
                    }}
                  >
                    <Text
                      style={[styles.dayText, off && styles.dayTextOff, chosen && styles.dayTextOn]}
                    >
                      {dayParts(target.day).weekday.charAt(0)}
                    </Text>
                    <Text
                      style={[styles.dayDate, off && styles.dayTextOff, chosen && styles.dayTextOn]}
                    >
                      {dayParts(target.day).date}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Heure, ${time === null ? 'aucune' : formatClock(time)}`}
              disabled={busy}
              style={styles.field}
              onPress={() => {
                setPicking(true);
              }}
            >
              <Text style={styles.fieldLabel}>Heure</Text>
              <Text style={styles.fieldValue}>{time === null ? 'Aucune' : formatClock(time)}</Text>
            </Pressable>
            {picking && (
              <DateTimePicker
                testID="session-time-picker"
                value={wallTime(session.day, time)}
                mode="time"
                is24Hour
                onValueChange={(_event, date) => {
                  setPicking(false);
                  setTime(timeOf(date));
                }}
                onDismiss={() => {
                  setPicking(false);
                }}
              />
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={moveButtonLabel(day ?? session.day, time)}
              accessibilityState={{ disabled: !canMove || busy, busy }}
              disabled={!canMove || busy}
              style={[styles.big, (!canMove || busy) && styles.off]}
              onPress={() => {
                // The hour is always sent, the session's own when it was not changed: the server
                // then keeps exactly what the panel shows.
                void apply({ action: 'move', day: day ?? session.day, time });
              }}
            >
              <Text style={styles.bigText}>{moveButtonLabel(day ?? session.day, time)}</Text>
            </Pressable>
            <View style={styles.separator} />
          </>
        )}
        <OptionRow
          icon={Redo2}
          label="Reporter à la semaine prochaine"
          disabled={busy}
          onPress={() => {
            void apply({ action: 'postpone' });
          }}
        />
        <OptionRow
          icon={SkipForward}
          label="Sauter cette séance"
          disabled={busy || session.status === 'skipped'}
          onPress={() => {
            void apply({ action: 'skip' });
          }}
        />
        {session.exercises.length > 0 && (
          <OptionRow
            icon={Repeat}
            label="Remplacer un exercice"
            disabled={busy}
            onPress={() => {
              setReplacing((open) => !open);
            }}
          />
        )}
        {replacing &&
          session.exercises.map((exercise) => (
            <StartDiscussionButton
              key={exercise.id}
              label={`Remplacer « ${exercise.name} »`}
              message={replaceMessage(session, exercise.name)}
            />
          ))}
        <SheetError message={error} testID="session-menu-failed" />
      </ScrollView>
    </BottomSheet>
  );
}

/** The title of the option « Déplacer à un autre jour », with its icon. */
function OptionTitle({ icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <View style={styles.option}>
      <Icon icon={icon} size={iconSize.menu} color={colors.textSecondary} />
      <Text style={styles.optionText}>{text}</Text>
    </View>
  );
}

/** An option of the menu that acts at once. */
function OptionRow({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.option, disabled && styles.off]}
      onPress={onPress}
    >
      <Icon icon={icon} size={iconSize.menu} color={colors.textSecondary} />
      <Text style={styles.optionText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing[2] },
  option: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing[3] },
  optionText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  days: { flexDirection: 'row', gap: spacing[1] },
  day: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  dayCurrent: { borderStyle: 'dashed' },
  dayOff: { borderColor: colors.border },
  dayOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  dayText: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.caption },
  dayDate: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: 11 },
  dayTextOff: { color: colors.borderStrong },
  dayTextOn: { color: colors.onPrimaryButton },
  field: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  fieldLabel: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  fieldValue: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  big: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderRadius: radii.card,
    backgroundColor: colors.accent,
  },
  bigText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  off: { opacity: 0.4 },
  separator: { height: 1, marginVertical: spacing[1], backgroundColor: colors.borderStrong },
});
