import type { TrainingSessionDetail, TrainingSessionRescheduleRequest } from '@murphy/shared';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { dayParts, formatClock, longDate } from '../format/training';
import { moveButtonLabel, moveTargets, type MoveTarget } from '../format/trainingSession';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { BottomSheet, SheetAction, SheetError } from './BottomSheet';
import { Icon } from './Icon';
import { CalendarDays, Redo2, Repeat, SkipForward } from './icons';
import type { LucideIcon } from 'lucide-react-native';
import { REQUEST_WAITS, StartDiscussionButton } from './StartDiscussionButton';

interface TrainingSessionMenuProps {
  session: TrainingSessionDetail;
  /** The server's day. */
  today: string;
  /** The days of the session's week (4 to 10); none when its program is no longer active. */
  days: readonly string[];
  /** The sessions of that week, to grey out the days already taken. */
  week: readonly TrainingSessionDetail[];
  /**
   * A change is on its way, or the session is being read again after a failure: every change
   * waits. Held by the screen, so a menu closed and opened again still knows it.
   */
  busy: boolean;
  /** The failure of the last change, said in the panel. */
  error: string | null;
  /** Sends a change; the screen sends it once, and never through the offline queue. */
  onApply: (change: TrainingSessionRescheduleRequest) => void;
  /**
   * The server out of reach (#463): moving, postponing and skipping wait for the network, greyed
   * with « Avec le réseau ».
   */
  offline?: boolean;
  onClose: () => void;
}

/** The most days a row of the choice of the day holds: a week from Monday to Sunday. */
const DAYS_PER_ROW = 7;

/**
 * The days to choose from, in rows of seven at most: a long first week (8 to 10 days) wraps, each
 * day of its second row under the same day of the week of the first.
 */
function weekRows(targets: readonly MoveTarget[]): MoveTarget[][] {
  const rows: MoveTarget[][] = [];
  for (let start = 0; start < targets.length; start += DAYS_PER_ROW) {
    rows.push(targets.slice(start, start + DAYS_PER_ROW));
  }
  return rows;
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
 * its week, at its hour or another one; postpone it to the week after; skip it, once confirmed; or
 * ask Murphy for a variant of one of its exercises, the panel closed first. The changes apply at
 * once — the owner makes them — and the screen sends each one once (`busy`). Without the network
 * (#463), they wait for it, greyed.
 */
export function TrainingSessionMenu({
  session,
  today,
  days,
  week,
  busy,
  error,
  onApply,
  onClose,
  offline = false,
}: TrainingSessionMenuProps) {
  const [day, setDay] = useState<string | null>(null);
  const [time, setTime] = useState(session.time);
  const [picking, setPicking] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [confirmingSkip, setConfirmingSkip] = useState(false);

  const targets = moveTargets(days, week, session, today);
  const canMove = day !== null || time !== session.time;
  return (
    <BottomSheet testID="session-menu" title={session.title} onClose={onClose}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {offline && targets.length > 0 && (
          <OptionRow
            icon={CalendarDays}
            label="Déplacer à un autre jour"
            hint={NEEDS_NETWORK}
            disabled
            onPress={() => undefined}
          />
        )}
        {!offline && targets.length > 0 && (
          <>
            <OptionTitle icon={CalendarDays} text="Déplacer à un autre jour" />
            <View style={styles.days}>
              {weekRows(targets).map((row) => (
                <View key={row[0]?.day ?? ''} testID="session-move-days-row" style={styles.daysRow}>
                  {row.map((target) => {
                    const off = target.state !== 'free';
                    const chosen = target.day === day;
                    return (
                      <Pressable
                        key={target.day}
                        testID={`session-move-day-${target.state}`}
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
                          style={[
                            styles.dayText,
                            off && styles.dayTextOff,
                            chosen && styles.dayTextOn,
                          ]}
                        >
                          {dayParts(target.day).weekday.charAt(0)}
                        </Text>
                        <Text
                          style={[
                            styles.dayDate,
                            off && styles.dayTextOff,
                            chosen && styles.dayTextOn,
                          ]}
                        >
                          {dayParts(target.day).date}
                        </Text>
                      </Pressable>
                    );
                  })}
                  {Array.from({ length: DAYS_PER_ROW - row.length }, (_, index) => (
                    <View key={`spacer-${String(index)}`} style={styles.daySpacer} />
                  ))}
                </View>
              ))}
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
              testID="session-move-confirm"
              accessibilityRole="button"
              accessibilityLabel={moveButtonLabel(day ?? session.day, time)}
              accessibilityState={{ disabled: !canMove || busy, busy }}
              disabled={!canMove || busy}
              style={[styles.big, (!canMove || busy) && styles.off]}
              onPress={() => {
                // The hour is always sent, the session's own when it was not changed: the server
                // then keeps exactly what the panel shows.
                onApply({ action: 'move', day: day ?? session.day, time });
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
          hint={offline ? NEEDS_NETWORK : undefined}
          disabled={busy || offline}
          onPress={() => {
            onApply({ action: 'postpone' });
          }}
        />
        <OptionRow
          icon={SkipForward}
          label="Sauter cette séance"
          hint={offline ? NEEDS_NETWORK : undefined}
          disabled={busy || offline || session.status === 'skipped'}
          onPress={() => {
            setConfirmingSkip(true);
          }}
        />
        {confirmingSkip && (
          <View style={styles.confirm}>
            <Text accessibilityLiveRegion="polite" style={styles.optionText}>
              Sauter cette séance ?
            </Text>
            <View style={styles.choices}>
              <SheetAction
                label="Annuler"
                onPress={() => {
                  setConfirmingSkip(false);
                }}
              />
              <SheetAction
                label="Oui, sauter"
                danger
                busy={busy}
                onPress={() => {
                  setConfirmingSkip(false);
                  onApply({ action: 'skip' });
                }}
              />
            </View>
          </View>
        )}
        {session.exercises.length > 0 && (
          <OptionRow
            icon={Repeat}
            label="Remplacer un exercice"
            hint={offline ? REQUEST_WAITS : undefined}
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
              onStarted={onClose}
              waitOffline
            />
          ))}
        <SheetError message={error} testID="session-menu-failed" />
      </ScrollView>
    </BottomSheet>
  );
}

/** What a change of the program says without the network (#463). */
const NEEDS_NETWORK = 'Avec le réseau';

/** The title of the option « Déplacer à un autre jour », with its icon. */
function OptionTitle({ icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <View style={styles.option}>
      <Icon icon={icon} size={iconSize.menu} color={colors.textSecondary} />
      <Text style={styles.optionText}>{text}</Text>
    </View>
  );
}

/** An option of the menu that acts at once; `hint` says under it why it waits. */
function OptionRow({
  icon,
  label,
  hint,
  disabled,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  hint?: string | undefined;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.option, disabled && styles.off]}
      onPress={onPress}
    >
      <Icon icon={icon} size={iconSize.menu} color={colors.textSecondary} />
      <View style={styles.optionWords}>
        <Text style={styles.optionText}>{label}</Text>
        {hint !== undefined && <Text style={styles.optionHint}>{hint}</Text>}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing[2] },
  option: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing[3] },
  optionText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  optionWords: { flexShrink: 1 },
  optionHint: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: 12 },
  days: { gap: spacing[1] },
  daysRow: { flexDirection: 'row', gap: spacing[1] },
  daySpacer: { flex: 1 },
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
  confirm: { gap: spacing[1] },
  choices: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] },
  separator: { height: 1, marginVertical: spacing[1], backgroundColor: colors.borderStrong },
});
