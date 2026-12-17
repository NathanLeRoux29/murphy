import DateTimePicker from '@react-native-community/datetimepicker';
import {
  instantOfDayTime,
  MAX_REMINDER_TEXT_LENGTH,
  reminderTextSchema,
  type CreateReminderRequest,
  type Reminder,
  type ReminderRepeat,
  type UpdateReminderRequest,
} from '@murphy/shared';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  dayLongLabel,
  monthlyHint,
  newReminderForm,
  reminderFormOf,
  repeatOfForm,
  type ReminderForm,
} from '../format/reminders';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { CountedField } from './CountedField';
import { useSender, type SendOutcome } from './useSender';

export interface ReminderPanelProps {
  /** The reminder to change, `null` for a new one. */
  reminder: Reminder | null;
  /** The moment the panel opened: the default hour, and what « already past » means. */
  now: number;
  /** The phone's time zone: the one a new reminder is written in. */
  timeZone: string;
  create: (request: CreateReminderRequest) => Promise<SendOutcome>;
  update: (id: string, change: UpdateReminderRequest) => Promise<SendOutcome>;
  cancel: (id: string) => Promise<SendOutcome>;
  onClose: () => void;
}

/** The repetitions the panel offers, as the mockup names them. */
const KINDS: readonly [ReminderRepeat['kind'], string][] = [
  ['none', 'Une fois'],
  ['daily', 'Tous les jours'],
  ['weekly', 'Chaque semaine'],
  ['monthly', 'Chaque mois'],
];

/** The days of the week, Monday first: `0` is Sunday, as the reminders count them. */
const WEEKDAYS: readonly [number, string, string][] = [
  [1, 'L', 'lundi'],
  [2, 'M', 'mardi'],
  [3, 'M', 'mercredi'],
  [4, 'J', 'jeudi'],
  [5, 'V', 'vendredi'],
  [6, 'S', 'samedi'],
  [0, 'D', 'dimanche'],
];

/** A day and an hour of the form, as the phone's pickers hold them: its own components. */
function pickerValue(day: string, time: string): Date {
  const [year = 1970, month = 1, date = 1] = day.split('-').map(Number);
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return new Date(year, month - 1, date, hour, minute, 0, 0);
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** Whether two repetitions say the same. */
function sameRepeat(left: ReminderRepeat, right: ReminderRepeat): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * The panel of a reminder (#282, section 4 of the mockup): its text, its day and its hour with the
 * phone's own pickers, and its repetition. A new one is created; an existing one is changed —
 * only what changed is sent — or cancelled, after a confirmation. It waits for the server, and
 * says its failure until the next try.
 */
export function ReminderPanel({
  reminder,
  now,
  timeZone,
  create,
  update,
  cancel,
  onClose,
}: ReminderPanelProps) {
  const [before] = useState<ReminderForm>(() =>
    reminder === null ? newReminderForm(now, timeZone) : reminderFormOf(reminder),
  );
  const [form, setForm] = useState<ReminderForm>(before);
  const [picker, setPicker] = useState<'date' | 'time' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, setError, send, close } = useSender(onClose);

  const zone = reminder?.timeZone ?? timeZone;
  const text = reminderTextSchema.safeParse(form.text);
  const repeat = repeatOfForm(form);
  const instant = instantOfDayTime(form.day, form.time, zone);
  const moved = form.day !== before.day || form.time !== before.time;
  const repeatChanged =
    repeat !== null && reminder !== null && !sameRepeat(repeat, reminder.repeat);
  // Une heure passée n'est refusée qu'à un rappel qui ne se répète pas, et seulement quand on la
  // choisit : un rappel passé dont on ne change que le texte reste modifiable.
  const past =
    form.kind === 'none' &&
    instant <= now &&
    (reminder === null || moved || reminder.repeat.kind !== 'none');
  const changed = form.text.trim() !== reminder?.text || moved || repeatChanged;
  const valid = text.success && repeat !== null && !past;

  function change(next: Partial<ReminderForm>): void {
    setForm((current) => ({ ...current, ...next }));
    setError(null);
  }

  function save(): void {
    if (!text.success || repeat === null || past) return;
    const dueAt = new Date(instant).toISOString();
    if (reminder === null) {
      void send(() => create({ text: text.data, dueAt, timeZone: zone, repeat }));
      return;
    }
    const delta: UpdateReminderRequest = {
      ...(text.data === reminder.text ? {} : { text: text.data }),
      ...(moved ? { dueAt } : {}),
      ...(repeatChanged ? { repeat } : {}),
    };
    void send(() => update(reminder.id, delta));
  }

  if (reminder !== null && confirming) {
    return (
      <BottomSheet testID="reminder-panel" title="Annuler le rappel ?" onClose={close}>
        <Text style={sheetStyles.body}>Ce rappel ne sonnera plus.</Text>
        <SheetError message={error} />
        <View style={sheetStyles.choices}>
          <SheetAction
            testID="reminder-cancel-keep"
            label="Garder"
            disabled={busy}
            onPress={() => {
              setConfirming(false);
              setError(null);
            }}
          />
          <SheetAction
            testID="reminder-cancel-confirm"
            label="Annuler le rappel"
            danger
            busy={busy}
            onPress={() => {
              void send(() => cancel(reminder.id));
            }}
          />
        </View>
      </BottomSheet>
    );
  }

  return (
    <BottomSheet
      testID="reminder-panel"
      title={reminder === null ? 'Nouveau rappel' : 'Modifier le rappel'}
      atTop
      onClose={close}
    >
      <ScrollView
        style={styles.fields}
        contentContainerStyle={styles.fieldsContent}
        keyboardShouldPersistTaps="handled"
      >
        <CountedField
          testID="reminder-text"
          label="Texte du rappel"
          placeholder="Ex. : Appeler le garage"
          value={form.text}
          max={MAX_REMINDER_TEXT_LENGTH}
          editable={!busy}
          autoFocus={reminder === null}
          returnKeyType="done"
          onChange={(value) => {
            change({ text: value });
          }}
          onSubmit={() => undefined}
        />
        <Text style={styles.label}>Date</Text>
        <Pressable
          testID="reminder-date"
          accessibilityRole="button"
          accessibilityLabel={`Date : ${dayLongLabel(form.day)}`}
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          style={[sheetStyles.input, styles.field]}
          onPress={() => {
            setPicker('date');
          }}
        >
          <Text style={styles.fieldText}>{dayLongLabel(form.day)}</Text>
        </Pressable>
        <Text style={styles.label}>Heure</Text>
        <Pressable
          testID="reminder-time"
          accessibilityRole="button"
          accessibilityLabel={`Heure : ${form.time}`}
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          style={[sheetStyles.input, styles.field]}
          onPress={() => {
            setPicker('time');
          }}
        >
          <Text style={styles.fieldText}>{form.time}</Text>
        </Pressable>
        {past && <Text style={styles.problem}>Cette heure est déjà passée.</Text>}
        <Text style={styles.label}>Répétition</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Répétition" style={styles.wrap}>
          {KINDS.map(([kind, label]) => {
            const checked = form.kind === kind;
            return (
              <Pressable
                key={kind}
                testID={`reminder-repeat-${kind}`}
                accessibilityRole="radio"
                accessibilityLabel={label}
                accessibilityState={{ checked, disabled: busy }}
                disabled={busy}
                style={[styles.choice, checked && styles.choiceChecked]}
                onPress={() => {
                  change({ kind });
                }}
              >
                <Text style={[styles.choiceText, checked && styles.choiceTextChecked]}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {form.kind === 'weekly' && (
          <View style={styles.days}>
            {WEEKDAYS.map(([weekday, letter, name]) => {
              const checked = form.weekdays.includes(weekday);
              return (
                <Pressable
                  key={weekday}
                  testID={`reminder-weekday-${String(weekday)}`}
                  accessibilityRole="checkbox"
                  accessibilityLabel={name}
                  accessibilityState={{ checked, disabled: busy }}
                  disabled={busy}
                  style={[styles.day, checked && styles.choiceChecked]}
                  onPress={() => {
                    change({
                      weekdays: checked
                        ? form.weekdays.filter((one) => one !== weekday)
                        : [...form.weekdays, weekday],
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
        )}
        {form.kind === 'weekly' && form.weekdays.length === 0 && (
          <Text style={styles.problem}>Choisis au moins un jour.</Text>
        )}
        {form.kind === 'monthly' && <Text style={styles.hint}>{monthlyHint(form.monthDay)}</Text>}
        {reminder !== null && (
          <Pressable
            testID="reminder-cancel"
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            style={styles.cancel}
            onPress={() => {
              setConfirming(true);
              setError(null);
            }}
          >
            <Text style={styles.cancelText}>Annuler le rappel</Text>
          </Pressable>
        )}
      </ScrollView>
      <SheetError message={error} />
      <View style={sheetStyles.choices}>
        <SheetAction
          testID="reminder-close"
          label={reminder === null ? 'Annuler' : 'Fermer'}
          disabled={busy}
          onPress={close}
        />
        <SheetAction
          testID="reminder-save"
          label={reminder === null ? 'Créer' : 'Enregistrer'}
          busy={busy}
          disabled={!changed || !valid}
          onPress={save}
        />
      </View>
      {picker !== null && (
        <DateTimePicker
          testID="reminder-picker"
          value={pickerValue(form.day, form.time)}
          mode={picker}
          is24Hour
          onValueChange={(_event, date) => {
            setPicker(null);
            if (picker === 'date') {
              // Une nouvelle date donne aussi son jour à une répétition mensuelle.
              change({
                day: `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
                monthDay: date.getDate(),
              });
            } else {
              change({ time: `${pad(date.getHours())}:${pad(date.getMinutes())}` });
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

const styles = StyleSheet.create({
  fields: { flexShrink: 1 },
  fieldsContent: { gap: spacing[2] },
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  field: { justifyContent: 'center' },
  fieldText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  problem: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  hint: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] + 2 },
  choice: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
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
  choiceChecked: { borderColor: colors.accentDim, backgroundColor: colors.accentDim },
  choiceText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  choiceTextChecked: { color: colors.accent },
  cancel: { minHeight: MIN_TOUCH, justifyContent: 'center', alignSelf: 'flex-start' },
  cancelText: { color: colors.danger, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
