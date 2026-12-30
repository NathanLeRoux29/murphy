import { MAX_RECIPE_SERVINGS, MIN_RECIPE_SERVINGS, type MealSettings } from '@murphy/shared';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { mealsApi } from '../../api';
import { failureMessage, failureOf } from '../../api/errors';
import { BottomSheet } from '../../components/BottomSheet';
import { Icon } from '../../components/Icon';
import { Check, ChevronRight, Minus, Plus } from '../../components/icons';
import { formatClock } from '../../format/training';
import { syncMeals } from '../../reminders/app';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MIN_TOUCH,
  mascotColors,
  radii,
  spacing,
} from '../../theme';

type Load =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  | { stage: 'ready'; settings: MealSettings };

/** The height of a line of a card, as on the screen « Briefing du matin ». */
const ROW_HEIGHT = 56;

/** The days of the settings, 1 for Monday to 7 for Sunday. */
const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'] as const;

/** Which hour the phone's picker is choosing. */
type Picking = 'prepare' | 'cooking' | null;

const pad = (value: number): string => String(value).padStart(2, '0');

/** An hour `HH:MM` as the phone's time picker holds it: today, at that hour. */
function pickerValue(time: string): Date {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date;
}

/**
 * The screen « Réglages de la Cuisine » (#602, mockup of the week, section 5), opened by the
 * button of the tab Semaine: « Préparer la semaine » (a switch, the day and the hour), « Avant de
 * cuisiner » (a switch and the hour), both off at first, and the servings a slot gets by default.
 * Each change is stored at once on the server, then the notifications follow it; a change the
 * server did not take goes back to what it was, and the screen says why.
 */
export default function MealSettingsScreen() {
  const insets = useSafeAreaInsets();
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState<Picking>(null);
  const [choosingDay, setChoosingDay] = useState(false);

  useEffect(() => {
    let current = true;
    mealsApi.getSettings().then(
      (settings) => {
        if (current) setLoad({ stage: 'ready', settings });
      },
      (failure: unknown) => {
        if (current) setLoad({ stage: 'failed', message: failureMessage(failureOf(failure)) });
      },
    );
    return () => {
      current = false;
    };
  }, []);

  if (load.stage === 'loading') {
    return (
      <View testID="meal-settings-screen" style={styles.screen}>
        <Text style={[styles.explanation, styles.content]}>Chargement…</Text>
      </View>
    );
  }
  if (load.stage === 'failed') {
    return (
      <View testID="meal-settings-screen" style={[styles.screen, styles.content]}>
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {load.message}
        </Text>
      </View>
    );
  }

  const { settings } = load;
  const { prepareWeek, beforeCooking, defaultServings } = settings;

  /** Shows the change at once, stores it, and goes back to `settings` if the server refused it. */
  async function save(next: MealSettings) {
    setError(null);
    setSaving(true);
    setLoad({ stage: 'ready', settings: next });
    try {
      const stored = await mealsApi.putSettings(next);
      setLoad({ stage: 'ready', settings: stored });
      void syncMeals({ settings: stored });
    } catch (failure) {
      setLoad({ stage: 'ready', settings });
      setError(`Réglage non enregistré. ${failureMessage(failureOf(failure))}`);
    } finally {
      setSaving(false);
    }
  }

  const prepareOff = !prepareWeek.enabled || saving;
  const cookingOff = !beforeCooking.enabled || saving;
  const day = DAYS[prepareWeek.day - 1] ?? '';
  const prepareClock = formatClock(prepareWeek.time);
  const cookingClock = formatClock(beforeCooking.time);

  return (
    <ScrollView
      testID="meal-settings-screen"
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
    >
      <View style={styles.card}>
        <SettingSwitch
          label="Préparer la semaine"
          detail="si la semaine suivante est vide"
          on={prepareWeek.enabled}
          saving={saving}
          onPress={() =>
            void save({
              ...settings,
              prepareWeek: { ...prepareWeek, enabled: !prepareWeek.enabled },
            })
          }
        />
        <Row
          testID="meal-settings-day"
          name="Jour"
          value={day}
          label={`Jour, ${day}`}
          off={!prepareWeek.enabled}
          disabled={prepareOff}
          divided
          onPress={() => {
            setChoosingDay(true);
          }}
        />
        <Row
          testID="meal-settings-prepare-hour"
          name="Heure"
          value={prepareClock}
          label={`Heure de la préparation, ${prepareClock}`}
          off={!prepareWeek.enabled}
          disabled={prepareOff}
          onPress={() => {
            setPicking('prepare');
          }}
        />
      </View>
      <View style={styles.card}>
        <SettingSwitch
          label="Avant de cuisiner"
          detail="le repas du soir et « Cuisiner »"
          on={beforeCooking.enabled}
          saving={saving}
          onPress={() =>
            void save({
              ...settings,
              beforeCooking: { ...beforeCooking, enabled: !beforeCooking.enabled },
            })
          }
        />
        <Row
          testID="meal-settings-cooking-hour"
          name="Heure"
          value={cookingClock}
          label={`Heure du repas du soir, ${cookingClock}`}
          off={!beforeCooking.enabled}
          disabled={cookingOff}
          onPress={() => {
            setPicking('cooking');
          }}
        />
      </View>
      <View style={[styles.card, styles.row]}>
        <View style={styles.texts}>
          <Text style={styles.name}>Parts par défaut</Text>
          <Text style={styles.detail}>pour un repas posé dans une case</Text>
        </View>
        <Stepper
          label="Moins de parts"
          icon={Minus}
          disabled={saving || defaultServings <= MIN_RECIPE_SERVINGS}
          onPress={() => void save({ ...settings, defaultServings: defaultServings - 1 })}
        />
        <Text testID="meal-settings-servings" style={styles.servings}>
          {String(defaultServings)}
        </Text>
        <Stepper
          label="Plus de parts"
          icon={Plus}
          disabled={saving || defaultServings >= MAX_RECIPE_SERVINGS}
          onPress={() => void save({ ...settings, defaultServings: defaultServings + 1 })}
        />
      </View>
      <Text style={styles.explanation}>
        Les deux notifications sont coupées au départ. Le briefing du matin suit ses propres
        réglages.
      </Text>
      {error !== null && (
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {error}
        </Text>
      )}
      {choosingDay && (
        <BottomSheet
          testID="meal-settings-days"
          title="Jour"
          onClose={() => {
            setChoosingDay(false);
          }}
        >
          <View accessibilityRole="radiogroup" accessibilityLabel="Jour">
            {DAYS.map((name, index) => {
              const checked = prepareWeek.day === index + 1;
              return (
                <Pressable
                  key={name}
                  accessibilityRole="radio"
                  accessibilityLabel={name}
                  accessibilityState={{ checked }}
                  style={styles.day}
                  onPress={() => {
                    setChoosingDay(false);
                    if (!checked) {
                      void save({ ...settings, prepareWeek: { ...prepareWeek, day: index + 1 } });
                    }
                  }}
                >
                  <Text style={[styles.name, checked && styles.dayOn]}>{name}</Text>
                  {checked && <Icon icon={Check} size={iconSize.small} color={colors.accent} />}
                </Pressable>
              );
            })}
          </View>
        </BottomSheet>
      )}
      {picking !== null && (
        <DateTimePicker
          testID="meal-settings-picker"
          value={pickerValue(picking === 'prepare' ? prepareWeek.time : beforeCooking.time)}
          mode="time"
          is24Hour
          onValueChange={(_event, date) => {
            const which = picking;
            setPicking(null);
            const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
            if (which === 'prepare' && time !== prepareWeek.time) {
              void save({ ...settings, prepareWeek: { ...prepareWeek, time } });
            } else if (which === 'cooking' && time !== beforeCooking.time) {
              void save({ ...settings, beforeCooking: { ...beforeCooking, time } });
            }
          }}
          onDismiss={() => {
            setPicking(null);
          }}
        />
      )}
    </ScrollView>
  );
}

/** A switch of the screen, with the line that says when its notification comes. */
function SettingSwitch({
  label,
  detail,
  on,
  saving,
  onPress,
}: {
  label: string;
  detail: string;
  on: boolean;
  saving: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={detail}
      accessibilityState={{ checked: on, disabled: saving, busy: saving }}
      disabled={saving}
      style={[styles.row, styles.rowDivided]}
      onPress={onPress}
    >
      <View style={styles.texts}>
        <Text style={styles.name}>{label}</Text>
        <Text style={styles.detail}>{detail}</Text>
      </View>
      <View style={[styles.track, on && styles.trackOn]}>
        <View style={[styles.thumb, on && styles.thumbOn]} />
      </View>
    </Pressable>
  );
}

/** A line that opens a choice: greyed and inactive while its switch is off. */
function Row({
  testID,
  name,
  value,
  label,
  off,
  disabled,
  divided = false,
  onPress,
}: {
  testID: string;
  name: string;
  value: string;
  label: string;
  off: boolean;
  disabled: boolean;
  divided?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.row, styles.sub, divided && styles.rowDivided, off && styles.rowOff]}
      onPress={onPress}
    >
      <Text style={styles.name}>{name}</Text>
      <Text style={styles.value}>{value}</Text>
      <Icon icon={ChevronRight} size={iconSize.small} color={colors.textSecondary} />
    </Pressable>
  );
}

/** − or + of the servings by default. */
function Stepper({
  label,
  icon,
  disabled,
  onPress,
}: {
  label: string;
  icon: typeof Minus;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.stepper, disabled && styles.stepperOff]}
      onPress={onPress}
    >
      <Icon icon={icon} size={iconSize.small} color={colors.textStrong} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[3] },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
  },
  row: {
    minHeight: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
  },
  /** A line under its switch, set in a little, as the mockup does. */
  sub: { paddingLeft: spacing[5] },
  rowDivided: { borderBottomWidth: 1, borderBottomColor: colors.border },
  /** A line of a notification switched off: still shown, greyed. */
  rowOff: { opacity: 0.4 },
  texts: { flex: 1, gap: 2, paddingVertical: spacing[2] },
  name: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  detail: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  value: {
    marginLeft: 'auto',
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  track: {
    marginLeft: 'auto',
    width: 52,
    height: 32,
    borderRadius: 16,
    padding: 4,
    justifyContent: 'center',
    alignItems: 'flex-start',
    backgroundColor: colors.borderStrong,
  },
  trackOn: { alignItems: 'flex-end', backgroundColor: colors.accent },
  thumb: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.textSecondary },
  thumbOn: { backgroundColor: mascotColors.face },
  stepper: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  stepperOff: { opacity: 0.4 },
  servings: {
    minWidth: 24,
    textAlign: 'center',
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  day: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing[2],
  },
  dayOn: { color: colors.accent },
  explanation: {
    marginHorizontal: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
});
