import { MAX_REPEAT_COUNT, type ActionArgs, type CalendarCard } from '@murphy/shared';
import { useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';

import {
  calendarEdit,
  endDateAfterMove,
  frenchDateLong,
  frenchTime,
  MAX_EVENT_TITLE_LENGTH,
  repeatAfterMove,
  repeatEdit,
  repeatForm,
  type CalendarForm,
  type RepeatEnd,
  type RepeatForm,
  type RepeatFrequency,
} from '../format/calendarCard';
import type { ActionOutcome } from '../state/actionCard';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { announcePolitely } from './announcePolitely';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { HIDDEN } from './common';
import { CountedField } from './CountedField';
import { useKeyboardShown } from './useKeyboardShown';
import { useSender } from './useSender';

/**
 * The panel « Modifier » of a card of the agenda (mockup of the 2026-12-05, part 5): the title
 * with its counter, the date, « Toute la journée » — a switch that hides the hours —, the start,
 * the end or a length (30 min, 1 h, 1 h 30, 2 h), the place, the calendar among the ones the
 * card says are writable, the description. No reminder: the event keeps the defaults of the
 * calendar. The date and the hours open the phone's own pickers
 * (`@react-native-community/datetimepicker`, a native module: a new APK). The times are those
 * the card holds, in the zone the server gave — the phone's zone never touches them. «
 * Enregistrer » sends the arguments (`PATCH /actions/:id`); the card comes back from the server
 * with its overlaps computed again. Moving the date of the start moves the end by the same
 * number of days — the length of the event is kept — until the user sets the end day themselves.
 * A creation also takes its « Répétition » (mockup of the 2026-12-10, part 2): the frequency, the
 * days of a weekly one, every how many, and the end — « Jamais », « Le… » a day, « Après… » a
 * number of times; plain settings, the server writes the rule. The fields scroll when they are
 * taller than the screen. Modal, at the top for the keyboard: the system's back closes it without
 * changing anything, except while the server is answering.
 */

/** A wall time or day as the phone's pickers read it: the components as they stand, locally. */
function wallDate(day: string, hour = 12, minute = 0): Date {
  return new Date(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)),
    hour,
    minute,
    0,
    0,
  );
}

/** The day a picker gave back, `YYYY-MM-DD`, its components read where they were written. */
function dayOf(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const year = String(date.getFullYear());
  return `${year}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The hour a picker gave back, `HH:MM`, read the same way. */
function timeOf(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The lengths the panel offers, in minutes, as the mockup names them. */
const DURATIONS = [
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 h' },
  { minutes: 90, label: '1 h 30' },
  { minutes: 120, label: '2 h' },
] as const;

type Duration = (typeof DURATIONS)[number]['minutes'];

/** How the end is given: at an hour, or by how long the event lasts. */
type EndMode = 'end' | 'dur';

const PROBLEM_TEXTS = {
  title: 'Le titre ne peut pas être vide.',
  titleLength: 'Le titre est trop long : 120 caractères au plus.',
  end: 'La fin doit être après le début.',
} as const;

/** The text fields brought back in sight above the keyboard, below the title. */
type TypedField = 'count' | 'location' | 'description';

/** The room left above a field brought back in sight, for its label. */
const LABEL_ROOM = 32;

const REPEAT_PROBLEM_TEXTS = {
  weekdays: 'Choisis au moins un jour.',
  startDay: 'Le premier jour de l’événement doit être l’un des jours choisis.',
  until: 'La fin de la répétition ne peut pas tomber avant le début.',
  count: `Le nombre de fois va de 1 à ${String(MAX_REPEAT_COUNT)}.`,
} as const;

/** The frequencies of the réglage « Répétition », as the mockup names them. */
const FREQUENCIES: readonly (readonly [RepeatFrequency, string])[] = [
  ['none', 'Aucune'],
  ['daily', 'Chaque jour'],
  ['weekly', 'Chaque semaine'],
  ['monthly', 'Chaque mois'],
  ['yearly', 'Chaque année'],
];

/** The days of the week from Monday on, `0` being Sunday: their letter, and their name. */
const WEEKDAYS: readonly (readonly [number, string, string])[] = [
  [1, 'L', 'lundi'],
  [2, 'M', 'mardi'],
  [3, 'M', 'mercredi'],
  [4, 'J', 'jeudi'],
  [5, 'V', 'vendredi'],
  [6, 'S', 'samedi'],
  [0, 'D', 'dimanche'],
];

/** The ends of a repetition, as the mockup names them. */
const ENDS: readonly (readonly [RepeatEnd, string])[] = [
  ['never', 'Jamais'],
  ['until', 'Le…'],
  ['count', 'Après…'],
];

/** The units of « Toutes les N », one and several, by frequency. */
const UNITS = {
  daily: ['jour', 'jours'],
  weekly: ['semaine', 'semaines'],
  monthly: ['mois', 'mois'],
  yearly: ['an', 'ans'],
} as const;

/** The intervals offered: 1 to 4, and the one the proposal holds when it is larger. */
function intervalsOf(current: number): number[] {
  return current > 4 ? [1, 2, 3, 4, current] : [1, 2, 3, 4];
}

/** A day with its year, for the end of a repetition: « jeudi 7 janvier 2027 ». */
function dateWithYear(day: string): string {
  return `${frenchDateLong(day)} ${day.slice(0, 4)}`;
}

/** What a breakdown (`503 unavailable`) says, in the issue's own words. */
const UNAVAILABLE_TEXT = 'Google Agenda ne répond pas. Réessaie dans un instant.';

/**
 * The length of an event, in minutes, when the panel offers it as one of its lengths: the real
 * length, from the start stamp to the end stamp — a soirée that crosses midnight counts too.
 */
function durationOf(form: CalendarForm): Duration | null {
  if (form.allDay) return null;
  const length = Math.round(
    (Date.parse(`${form.endDate}T${form.end}Z`) - Date.parse(`${form.date}T${form.start}Z`)) /
      60_000,
  );
  return DURATIONS.some(({ minutes }) => minutes === length) ? (length as Duration) : null;
}

export interface CalendarEditPanelProps {
  /** The card the panel edits: its operation, and the calendars it may propose. */
  card: CalendarCard;
  /** What the card says now (`calendarForm`): where the panel starts. */
  form: CalendarForm;
  /** All the arguments of the action: the ones the panel does not edit are sent back as they are. */
  args: ActionArgs;
  /** Sends the new arguments: the card shows what the server gives back. */
  onSave: (args: ActionArgs) => Promise<ActionOutcome>;
  onClose: () => void;
}

export function CalendarEditPanel({
  card,
  form: before,
  args,
  onSave,
  onClose,
}: CalendarEditPanelProps) {
  const [form, setForm] = useState<CalendarForm>(before);
  /** How the end is given, and the length it stands for when by how long — none until chosen. */
  const [endMode, setEndMode] = useState<EndMode>('end');
  const [duration, setDuration] = useState<Duration | null>(durationOf(before));
  /** Whether the user set the end day themselves: the start day no longer carries it. */
  const [endDateTouched, setEndDateTouched] = useState(false);
  /** The picker shown, `null` for none: one at a time. */
  const [picker, setPicker] = useState<'date' | 'enddate' | 'start' | 'end' | 'until' | null>(null);
  /** The réglage « Répétition » of a creation, `null` on a change. */
  const [repeatBefore] = useState<RepeatForm | null>(() => repeatForm(card, args));
  const [repeat, setRepeat] = useState<RepeatForm | null>(repeatBefore);
  const { busy, error, setError, send, close } = useSender<ActionOutcome>(onClose);
  /** The fields that scroll, brought back to the one typed in when the keyboard covers it. */
  const fields = useRef<ScrollViewInstance>(null);
  /** Where each text field stands in the scrolled content, and the one typed in. */
  const fieldTops = useRef(new Map<TypedField, number>());
  const focused = useRef<TypedField | null>(null);
  const keyboardShown = useKeyboardShown();

  /** Scrolls the field typed in to the top of the scrolled zone, its label above it. */
  function scrollToFocused() {
    const top = focused.current === null ? undefined : fieldTops.current.get(focused.current);
    if (!keyboardShown || top === undefined) return;
    fields.current?.scrollTo({ y: Math.max(0, top - LABEL_ROOM), animated: true });
  }

  // The keyboard opens over the panel: the field typed in comes back in sight.
  useEffect(scrollToFocused, [keyboardShown]);

  function layOutField(field: TypedField, event: LayoutChangeEvent) {
    fieldTops.current.set(field, event.nativeEvent.layout.y);
  }

  function focusField(field: TypedField) {
    focused.current = field;
    // From one field to another, the keyboard left open: the new one comes in sight too.
    scrollToFocused();
  }

  function blurField(field: TypedField) {
    if (focused.current === field) focused.current = null;
  }

  /** What « Enregistrer » sends: the fields show exactly it. */
  const shown: CalendarForm = resolvedForm(form, endMode, duration);
  const event = calendarEdit(card, args, before, shown);
  const repeated =
    repeat === null || repeatBefore === null ? null : repeatEdit(repeat, repeatBefore, shown.date);
  const repeatProblem = repeated?.problem ?? null;
  const edit = {
    args: repeated?.repeat === undefined ? event.args : { ...event.args, repeat: repeated.repeat },
    changed: event.changed || repeated?.changed === true,
    valid: event.valid && repeatProblem === null,
  };
  const problemText =
    !event.valid && event.problem !== null
      ? PROBLEM_TEXTS[event.problem]
      : repeatProblem !== null
        ? REPEAT_PROBLEM_TEXTS[repeatProblem]
        : null;

  function changeRepeat(next: Partial<RepeatForm>) {
    setRepeat((current) => (current === null ? current : { ...current, ...next }));
    setError(null);
  }

  function change(next: Partial<CalendarForm>) {
    setForm((current) => ({ ...current, ...next }));
    setError(null);
  }

  function switchEndMode(mode: EndMode) {
    setEndMode(mode);
    if (mode === 'dur') {
      // Opening the tab changes nothing: the real length of the event is checked when it is one
      // of the choices, nothing is when it is not, and nothing is recomputed until a choice.
      setDuration(durationOf(form));
    } else if (duration !== null) {
      // Coming back to the hour, the field takes what a chosen length gave: never a stale value.
      setForm((current) => resolvedForm(current, 'dur', duration));
    }
  }

  function save() {
    if (!edit.changed || !edit.valid) return;
    void send(async () => {
      const outcome = await onSave(edit.args);
      if (outcome.ok) {
        onClose();
        announcePolitely('Proposition modifiée');
        return outcome;
      }
      // A breakdown the server answers `unavailable`: said in the issue's own words, whatever
      // wording the server carries — the owner reads the same sentence each time.
      return outcome.status === 503
        ? { ok: false, message: UNAVAILABLE_TEXT }
        : { ok: false, message: outcome.message };
    });
  }

  return (
    <BottomSheet testID="action-edit" title="Modifier l’événement" atTop onClose={close}>
      {/* The fields scroll when the panel is taller than the screen — a creation that repeats
          brings its réglage —; the error and the buttons stay in sight below them. */}
      <ScrollView
        ref={fields}
        testID="action-edit-fields"
        onLayout={() => {
          scrollToFocused();
        }}
        style={styles.fields}
        contentContainerStyle={styles.fieldsContent}
        keyboardShouldPersistTaps="handled"
      >
        <CountedField
          testID="action-edit-title"
          counterTestID="action-edit-count"
          label="Titre"
          value={form.title}
          max={MAX_EVENT_TITLE_LENGTH}
          editable={!busy}
          returnKeyType="done"
          onChange={(title) => {
            change({ title });
          }}
          onSubmit={() => undefined}
        />
        <Text style={styles.label}>Date</Text>
        <Pressable
          testID="action-edit-date"
          accessibilityRole="button"
          accessibilityLabel={`Date : ${frenchDateLong(form.date)}`}
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          style={[sheetStyles.input, styles.field]}
          onPress={() => {
            setPicker('date');
          }}
        >
          <Text style={styles.fieldText}>{frenchDateLong(form.date)}</Text>
        </Pressable>
        {(form.allDay || shown.endDate !== shown.date) && (
          <>
            <Text style={styles.label}>Fin</Text>
            <Pressable
              testID="action-edit-enddate"
              accessibilityRole="button"
              accessibilityLabel={`Fin : ${frenchDateLong(shown.endDate)}`}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              style={[sheetStyles.input, styles.field]}
              onPress={() => {
                setPicker('enddate');
              }}
            >
              <Text style={styles.fieldText}>{frenchDateLong(shown.endDate)}</Text>
            </Pressable>
          </>
        )}
        <Pressable
          testID="action-edit-allday"
          accessibilityRole="switch"
          accessibilityLabel="Toute la journée"
          accessibilityState={{ checked: form.allDay, disabled: busy }}
          disabled={busy}
          style={styles.switchRow}
          onPress={() => {
            // An event that ended at the very next midnight (23 h → 0 h) is one evening: whole
            // day, it takes the start's day alone, not two. Switching the hours back on, the
            // evening returns as it was: the end goes back to the day after the start.
            const next = !form.allDay;
            if (
              next &&
              !form.allDay &&
              form.endDate === dayShifted(form.date, 1) &&
              form.end === '00:00'
            ) {
              change({ allDay: true, endDate: form.date });
            } else if (
              !next &&
              before.endDate === dayShifted(before.date, 1) &&
              before.end === '00:00' &&
              form.end === '00:00' &&
              form.endDate === form.date
            ) {
              change({ allDay: false, endDate: dayShifted(form.date, 1) });
            } else {
              change({ allDay: next });
            }
          }}
        >
          <Text style={styles.switchText}>Toute la journée</Text>
          <View style={[styles.knob, form.allDay && styles.knobOn]}>
            <View style={[styles.knobDot, form.allDay && styles.knobDotOn]} />
          </View>
        </Pressable>
        {!form.allDay && (
          <>
            <Text style={styles.label}>Début</Text>
            <Pressable
              testID="action-edit-start"
              accessibilityRole="button"
              accessibilityLabel={`Début : ${frenchTime(`${form.date}T${form.start}`)}`}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              style={[sheetStyles.input, styles.field]}
              onPress={() => {
                setPicker('start');
              }}
            >
              <Text style={styles.fieldText}>{frenchTime(`${form.date}T${form.start}`)}</Text>
            </Pressable>
            <View style={styles.endModes}>
              {(
                [
                  ['end', 'Heure de fin'],
                  ['dur', 'Durée'],
                ] as const
              ).map(([mode, label]) => (
                <Pressable
                  key={mode}
                  testID={`action-edit-endmode-${mode}`}
                  accessibilityRole="radio"
                  accessibilityLabel={label}
                  accessibilityState={{ checked: endMode === mode, disabled: busy }}
                  disabled={busy}
                  style={[styles.endMode, endMode === mode && styles.choiceChecked]}
                  onPress={() => {
                    switchEndMode(mode);
                  }}
                >
                  <Text style={[styles.choiceText, endMode === mode && styles.choiceTextChecked]}>
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {endMode === 'end' ? (
              <>
                <Text style={styles.label}>Heure de fin</Text>
                <Pressable
                  testID="action-edit-end"
                  accessibilityRole="button"
                  accessibilityLabel={`Heure de fin : ${frenchTime(`${form.date}T${form.end}`)}`}
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  style={[sheetStyles.input, styles.field]}
                  onPress={() => {
                    setPicker('end');
                  }}
                >
                  <Text style={styles.fieldText}>{frenchTime(`${form.date}T${form.end}`)}</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Text style={styles.label}>Durée</Text>
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel="Durée"
                  style={styles.durations}
                >
                  {DURATIONS.map(({ minutes, label }) => (
                    <Pressable
                      key={minutes}
                      testID={`action-edit-duration-${String(minutes)}`}
                      accessibilityRole="radio"
                      accessibilityLabel={label}
                      accessibilityState={{ checked: duration === minutes, disabled: busy }}
                      disabled={busy}
                      style={[styles.duration, duration === minutes && styles.choiceChecked]}
                      onPress={() => {
                        setDuration(minutes);
                        // The end the length gives stands in the form at once, its day with it
                        // when it passes midnight: the card shows what will be sent.
                        setForm((current) => resolvedForm(current, 'dur', minutes));
                        setError(null);
                      }}
                    >
                      <Text
                        style={[
                          styles.choiceText,
                          duration === minutes && styles.choiceTextChecked,
                        ]}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </>
            )}
          </>
        )}
        {repeat !== null && (
          <>
            <Text style={styles.label}>Répétition</Text>
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel="Répétition"
              style={styles.wrap}
            >
              {FREQUENCIES.map(([frequency, label]) => {
                const checked = repeat.frequency === frequency;
                return (
                  <Pressable
                    key={frequency}
                    testID={`action-edit-repeat-${frequency}`}
                    accessibilityRole="radio"
                    accessibilityLabel={label}
                    accessibilityState={{ checked, disabled: busy }}
                    disabled={busy}
                    style={[styles.duration, checked && styles.choiceChecked]}
                    onPress={() => {
                      changeRepeat({ frequency });
                    }}
                  >
                    <Text style={[styles.choiceText, checked && styles.choiceTextChecked]}>
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {repeat.frequency === 'weekly' && (
              <>
                <Text style={styles.label}>Les jours</Text>
                <View accessibilityLabel="Jours de la semaine" style={styles.days}>
                  {WEEKDAYS.map(([day, letter, name]) => {
                    const checked = repeat.weekdays.includes(day);
                    return (
                      <Pressable
                        key={day}
                        testID={`action-edit-repeat-day-${String(day)}`}
                        accessibilityRole="checkbox"
                        accessibilityLabel={name}
                        accessibilityState={{ checked, disabled: busy }}
                        disabled={busy}
                        style={[styles.day, checked && styles.choiceChecked]}
                        onPress={() => {
                          changeRepeat({
                            weekdays: checked
                              ? repeat.weekdays.filter((one) => one !== day)
                              : [...repeat.weekdays, day],
                          });
                        }}
                      >
                        <Text style={[styles.choiceText, checked && styles.choiceTextChecked]}>
                          {letter}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            )}
            {repeat.frequency !== 'none' && (
              <>
                <Text style={styles.label}>
                  {repeat.frequency === 'weekly' ? 'Toutes les' : 'Tous les'}
                </Text>
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel="Intervalle"
                  style={styles.wrap}
                >
                  {intervalsOf(repeat.interval).map((interval) => {
                    const checked = repeat.interval === interval;
                    const [one, several] = UNITS[repeat.frequency as keyof typeof UNITS];
                    const label = `${String(interval)} ${interval === 1 ? one : several}`;
                    return (
                      <Pressable
                        key={interval}
                        testID={`action-edit-repeat-interval-${String(interval)}`}
                        accessibilityRole="radio"
                        accessibilityLabel={label}
                        accessibilityState={{ checked, disabled: busy }}
                        disabled={busy}
                        style={[styles.duration, checked && styles.choiceChecked]}
                        onPress={() => {
                          changeRepeat({ interval });
                        }}
                      >
                        <Text style={[styles.choiceText, checked && styles.choiceTextChecked]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={styles.label}>Fin</Text>
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel="Fin de la répétition"
                  style={styles.endModes}
                >
                  {ENDS.map(([end, label]) => {
                    const checked = repeat.end === end;
                    return (
                      <Pressable
                        key={end}
                        testID={`action-edit-repeat-end-${end}`}
                        accessibilityRole="radio"
                        accessibilityLabel={label}
                        accessibilityState={{ checked, disabled: busy }}
                        disabled={busy}
                        style={[styles.endMode, checked && styles.choiceChecked]}
                        onPress={() => {
                          changeRepeat({ end });
                        }}
                      >
                        <Text style={[styles.choiceText, checked && styles.choiceTextChecked]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {repeat.end === 'until' && (
                  <Pressable
                    testID="action-edit-repeat-until"
                    accessibilityRole="button"
                    accessibilityLabel={`Fin le : ${dateWithYear(repeat.until)}`}
                    accessibilityState={{ disabled: busy }}
                    disabled={busy}
                    style={[sheetStyles.input, styles.field]}
                    onPress={() => {
                      setPicker('until');
                    }}
                  >
                    <Text style={styles.fieldText}>{dateWithYear(repeat.until)}</Text>
                  </Pressable>
                )}
                {repeat.end === 'count' && (
                  <View
                    testID="action-edit-repeat-count-row"
                    onLayout={(layout) => {
                      layOutField('count', layout);
                    }}
                    style={styles.countRow}
                  >
                    <TextInput
                      testID="action-edit-repeat-count"
                      onFocus={() => {
                        focusField('count');
                      }}
                      onBlur={() => {
                        blurField('count');
                      }}
                      accessibilityLabel="Nombre de fois"
                      style={[sheetStyles.input, styles.count]}
                      value={repeat.count}
                      onChangeText={(count) => {
                        changeRepeat({ count });
                      }}
                      editable={!busy}
                      keyboardType="number-pad"
                      returnKeyType="done"
                      maxLength={3}
                    />
                    <Text style={styles.fieldText}>fois</Text>
                  </View>
                )}
              </>
            )}
          </>
        )}
        <Text style={styles.label}>Lieu</Text>
        <TextInput
          testID="action-edit-location"
          onLayout={(layout) => {
            layOutField('location', layout);
          }}
          onFocus={() => {
            focusField('location');
          }}
          onBlur={() => {
            blurField('location');
          }}
          accessibilityLabel="Lieu"
          style={sheetStyles.input}
          value={form.location}
          onChangeText={(location) => {
            change({ location });
          }}
          editable={!busy}
          returnKeyType="done"
          placeholder="Facultatif"
          placeholderTextColor={colors.textSecondary}
        />
        <Text style={styles.label}>Agenda</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Agenda" style={styles.calendars}>
          {(card.writableCalendars ?? []).map((calendar) => {
            const checked = form.calendar === calendar.ref;
            return (
              <Pressable
                key={calendar.ref}
                testID={`action-edit-calendar-${calendar.ref}`}
                accessibilityRole="radio"
                accessibilityLabel={calendar.name}
                accessibilityState={{ checked, disabled: busy }}
                disabled={busy}
                style={[styles.calendar, checked && styles.choiceChecked]}
                onPress={() => {
                  change({ calendar: calendar.ref });
                }}
              >
                <View {...HIDDEN}>
                  <View
                    style={[
                      styles.calendarDot,
                      { backgroundColor: calendar.color ?? colors.textSecondary },
                    ]}
                  />
                </View>
                <Text style={[styles.choiceText, checked && styles.choiceTextChecked]}>
                  {calendar.name}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.hint}>Les agendas en lecture seule ne sont pas dans la liste.</Text>
        <Text style={styles.label}>Description</Text>
        <TextInput
          testID="action-edit-description"
          onLayout={(layout) => {
            layOutField('description', layout);
          }}
          onFocus={() => {
            focusField('description');
          }}
          onBlur={() => {
            blurField('description');
          }}
          accessibilityLabel="Description"
          style={[sheetStyles.input, styles.description]}
          value={form.description}
          onChangeText={(description) => {
            change({ description });
          }}
          editable={!busy}
          multiline
          textAlignVertical="top"
          placeholder="Facultatif"
          placeholderTextColor={colors.textSecondary}
        />
      </ScrollView>
      <SheetError testID="action-edit-error" message={error ?? problemText} />
      <View style={sheetStyles.choices}>
        <SheetAction testID="action-edit-cancel" label="Annuler" disabled={busy} onPress={close} />
        <SheetAction
          testID="action-edit-save"
          label="Enregistrer"
          busy={busy}
          disabled={!edit.changed || !edit.valid}
          onPress={save}
        />
      </View>
      {picker !== null && (
        <DateTimePicker
          testID="action-edit-picker"
          value={
            picker === 'date'
              ? wallDate(form.date)
              : picker === 'until'
                ? wallDate(repeat?.until ?? form.date)
                : picker === 'end'
                  ? wallDate(form.date, Number(form.end.slice(0, 2)), Number(form.end.slice(3, 5)))
                  : wallDate(
                      form.date,
                      Number(form.start.slice(0, 2)),
                      Number(form.start.slice(3, 5)),
                    )
          }
          mode={picker === 'start' || picker === 'end' ? 'time' : 'date'}
          is24Hour
          onValueChange={(_event, date) => {
            setPicker(null);
            if (picker === 'date') {
              // Moving the start day carries the end day by the same number of days — the
              // length of the event is kept — unless the user set the end day themselves.
              const next = dayOf(date);
              change({ date: next, endDate: endDateAfterMove(form, next, endDateTouched) });
              // A weekly repetition on the day of the start alone follows the start.
              setRepeat((current) =>
                current === null ? current : repeatAfterMove(current, form.date, next),
              );
            } else if (picker === 'until') {
              changeRepeat({ until: dayOf(date) });
            } else if (picker === 'enddate') {
              change({ endDate: dayOf(date) });
              setEndDateTouched(true);
            } else if (picker === 'start') change({ start: timeOf(date) });
            else {
              const time = timeOf(date);
              // An end hour that follows the start on the same day needs no other day — but only
              // on an event that crossed midnight by less than a day (23 h → 0 h 30): it comes
              // back to the start's day. A longer event keeps its own end day.
              if (form.endDate === dayShifted(form.date, 1) && time > form.start) {
                change({ end: time, endDate: form.date });
              } else {
                change({ end: time });
              }
            }
          }}
          onDismiss={() => {
            setPicker(null);
          }}
        />
      )}
    </BottomSheet>
  );
}

/** The minutes an hour holds: « 14:30 » is 870. */
function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

/** The hour the minutes hold, `HH:MM` on the clock's face, 0 h 00 included. */
function timeOfMinutes(at: number): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(Math.floor(at / 60) % 24)}:${pad(at % 60)}`;
}

/** The day carried by a number of days: its date alone moves, the rest stands. */
function dayShifted(day: string, days: number): string {
  if (days === 0) return day;
  const moved = new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return moved;
}

/**
 * The form « Enregistrer » sends: in the mode « Durée », the end is the start carried by the
 * length the user chose, the day going with it when it passes midnight. Without a chosen length
 * — none of the choices matched the event as it stood — the form stands as it is.
 */
function resolvedForm(
  form: CalendarForm,
  endMode: EndMode,
  duration: Duration | null,
): CalendarForm {
  if (form.allDay || endMode !== 'dur' || duration === null) return form;
  const at = minutesOf(form.start) + duration;
  return {
    ...form,
    end: timeOfMinutes(at),
    endDate: dayShifted(form.date, Math.floor(at / (24 * 60))),
  };
}

const styles = StyleSheet.create({
  fields: { flexShrink: 1 },
  fieldsContent: { gap: spacing[2] },
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  field: { justifyContent: 'center' },
  fieldText: {
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  switchRow: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  switchText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  knob: {
    width: 40,
    height: 24,
    borderRadius: 999,
    backgroundColor: colors.borderStrong,
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  knobOn: { backgroundColor: colors.accentDim },
  knobDot: { width: 18, height: 18, borderRadius: 9, backgroundColor: colors.textSecondary },
  knobDotOn: { backgroundColor: colors.accent },
  endModes: { flexDirection: 'row', gap: spacing[1] + 2 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] + 2 },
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
  countRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  count: { width: 88 },
  durations: { flexDirection: 'row', gap: spacing[1] + 2 },
  calendars: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] + 2 },
  duration: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  calendar: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  calendarDot: { width: 10, height: 10, borderRadius: 3 },
  endMode: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  choiceChecked: { borderColor: colors.accentDim, backgroundColor: colors.accentDim },
  choiceText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  choiceTextChecked: { color: colors.accent },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  description: { minHeight: 88, paddingVertical: spacing[2] },
});
